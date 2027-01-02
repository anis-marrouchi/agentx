// --- Inbound auth decision for the daemon's mesh surface ---
//
// Pure decision logic, kept out of the daemon class so it can be unit
// tested. The daemon wraps this with logging and the 401 response.
//
// Model: mesh peers have always sent `Authorization: Bearer <token>`
// (a2a/mesh.ts sendTask), so verifying it server-side is compatible with
// existing paired meshes. Loopback callers (CLI, same-host dashboard,
// local tools) are exempt. Installs with no token configured anywhere
// pass with a warning — that grace path is scheduled for removal.

export interface MeshAuthRequest {
  /** req.socket.remoteAddress */
  remoteAddress: string
  /** Raw Authorization header value ("" when absent). */
  authorizationHeader: string
  /** All tokens this node accepts: MESH_TOKEN, peer tokens, dashboard.token. */
  acceptedTokens: ReadonlySet<string>
  /** AGENTX_MESH_AUTH=off escape hatch. */
  enforcementDisabled?: boolean
  /** A browser says the request comes from another origin's page (see
   *  browser-origin.ts). Such a page is not the operator, even though the
   *  browser that sends it sits on loopback. */
  foreignBrowser?: boolean
}

export type MeshAuthDecision =
  | { allowed: true; reason: "disabled" | "loopback" | "token" | "no-tokens-configured" }
  | { allowed: false; reason: "missing-or-invalid-token" | "foreign-browser-origin" }

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

/** Routes gated for every method, reads included. Agent memory is
 *  injected into every future session of its agent, so an off-box write
 *  is a persistent prompt injection and an off-box read can leak what an
 *  agent noted down. Agents reach it with `curl localhost` from their own
 *  Bash, which the loopback exemption keeps working. */
export function isMeshGatedPath(path: string): boolean {
  return path === "/api/memory" || path.startsWith("/api/memory/") ||
    // The ask-an-agent drawer: a post runs a turn as the operator, and reads
    // return the conversations. The same-host dashboard reaches it over
    // loopback; one on another host sends a mesh token.
    path === "/api/assistant" || path.startsWith("/api/assistant/") ||
    // The Hub's Voice thread (#2108): voice questions and answers, typed
    // turns, like /voice/history.
    path === "/api/hub/voice-thread" ||
    // A voice provider's models and voices (#2859): read with this node's
    // key, and an ElevenLabs list names the account's own voices.
    path === "/voice/providers/options" ||
    path === "/voice/talk-models" ||
    // Guests in the owner's live talk (#3075): a guest hears what the owner
    // says and speaks in the talk, so who joins or leaves is the operator's.
    path === "/voice/live/guests" ||
    // A run's session (#2101 R4): every turn asked and answered in its chat.
    /^\/agents\/[^/]+\/tasks\/[^/]+\/session$/.test(path) ||
    // An agent's workspace, read only (#2101 R17): its folders and text files.
    /^\/agents\/[^/]+\/workspace$/.test(path) ||
    // The Git project an agent works in, read only (#2455).
    /^\/agents\/[^/]+\/project$/.test(path) ||
    // An agent's standing listeners and its newest wakes (#3194 B3).
    /^\/agents\/[^/]+\/listeners$/.test(path) ||
    // Why an agent or a guest may act on a home (#2150 explain): it names
    // grants, their homes and who holds a home lease.
    path === "/api/coord/explain" ||
    // An agent sets its own profile picture (#1425): it shows on every page.
    path === "/api/agent-picture" ||
    // Approvals list held memory facts and draft wiki articles, and a card
    // written from off-box would ask the operator in an agent's name.
    path === "/approvals" || path.startsWith("/approvals/") ||
    // The org chart names people, and a proposal asks the owner in an
    // agent's name (#1678).
    path === "/api/org" || path.startsWith("/api/org/") ||
    // Content drafts: posts not yet approved, and the owner's past posts.
    path === "/content" || path.startsWith("/content/") ||
    // Outside-API reads (#1696): they run with the owner's tokens and
    // return the owner's analytics.
    path === "/integrations" || path.startsWith("/integrations/") ||
    // What is on the owner's screen (#1100): card titles, held notices,
    // queued spoken lines and requests, with who raised each.
    path === "/screen" ||
    // A note is written in an agent's name into the owner's notes (#1062).
    path === "/native/notes" ||
    // The owner's answer on a version is saved from an agent's turn (#3727).
    path === "/versions" ||
    path === "/requests" || path.startsWith("/requests/") ||
    // The job ledger (#1861): every piece of assigned work, with who asked.
    path === "/jobs" || path.startsWith("/jobs/") ||
    // Follow-up runs name people, chats and what was said to them (#788).
    path === "/follow-up" || path.startsWith("/follow-up/") ||
    // Recent events name agents, chats and errors across the node.
    path === "/events/recent" || path === "/events/hub" || /^\/agents\/[^/]+\/events$/.test(path) ||
    // Delegations name which agents are working for which others.
    path === "/a2a/delegations" || path.startsWith("/a2a/delegations/") ||
    // Traces carry each task's full prompt and final answer.
    path === "/traces" || path.startsWith("/traces/") ||
    // The courtesy gate's log (#1921): the text of held chat messages and
    // who sent them. Its release (POST) is in MESH_PROTECTED_PATHS.
    path === "/situations/gate-log" ||
    // Each chat's situation (#1892 phase 2): chat ids and why the phase
    // moved, which can name a sender. Its override (POST) is in
    // MESH_PROTECTED_PATHS.
    path === "/situations" ||
    // Which signal sources run here and what they answer now (#1892
    // phase 3): whether the owner is in Focus or on a call, and with whom.
    path === "/situations/sources" ||
    // Per-request sources (#1892 phase 7): an agent asks the person and
    // reads their open apps, browser tabs or news; the read log. The
    // handlers also refuse every caller off this machine.
    path.startsWith("/situations/sources/") ||
    // The situation-phase seat's calibration report (#1892 phase 5):
    // counts only, gated like the gate log it is built from.
    path === "/situations/seat" ||
    // Past voice exchanges: what was asked and answered out loud. A
    // replay under it makes this host speak.
    path === "/voice/history" || path.startsWith("/voice/history/") ||
    // AgentX Voice's open requests (#1455): the same questions, and a
    // close may stop an agent's turn.
    path === "/voice/requests" || path.startsWith("/voice/requests/") ||
    // The phone app's voice: runs speech to text on this host and spends
    // its ElevenLabs quota (voice-io-api.ts).
    path === "/voice/transcribe" || path === "/voice/speak" ||
    // Files agents declared for the phone app: whatever an agent saved in
    // its workspace (app-files-api.ts).
    path === "/app-files" ||
    // Calls agents place to the owner (calls-api.ts): the reasons are
    // agent-written text, and a call makes this host ring and speak.
    path === "/calls" || path.startsWith("/calls/") ||
    // An agent session acting on this host's screen (#2955).
    path === "/computer" ||
    // An agent run's tool calls, passed on by the light helper (#3811): each
    // acts in the name of the run it says. The handler also refuses every
    // caller off this machine.
    path === "/mcp/rpc" ||
    // An agent watching the phone camera (camera-api.ts): a look runs the
    // agent's turn, and a snapshot writes a picture of the owner's
    // surroundings to disk.
    path === "/webrtc/camera" || path.startsWith("/webrtc/camera/") ||
    // The host's panel of guest meshes (guests/daemon-api.ts): names the
    // other organisations let in, what they may reach and what they did.
    path === "/mesh/guests" || path.startsWith("/mesh/guests/") ||
    // The wiki routes peers sync from: every raw entry is a task's text,
    // and articles include ones marked private to their agent.
    path === "/wiki/agents" || path === "/wiki/entries" ||
    path === "/wiki/articles" || path === "/wiki/article" ||
    // Notes agents leave for the wiki observe/sweep run (#825): what an
    // agent saw, kept inside the fleet. A peer forwards one with its token.
    path === "/wiki/notes" ||
    // The wiki page curator: runs an agent turn and rewrites a page (#818).
    path === "/api/wiki/curate" || path === "/api/wiki/curate/restore" ||
    // Stopped tasks and their resume plans (#857): each holds the request
    // and what the agent did. Stop and resume are control posts below.
    path === "/api/signals/stopped" || path.startsWith("/api/signals/stopped/") ||
    // Pre-merge reviews (#990): PRs, verdicts and what each review cost.
    path === "/api/review-gate/reviews" ||
    // What the owner was told (#1126): the words of every notice.
    path === "/owner/told" ||
    // Its number per day (#1936): counts only, but read from the same record.
    path === "/owner/told/number" ||
    // Where the owner is and was last seen (#1138 step B).
    path === "/owner/presence" ||
    // What each agent is on and what it finished (agentx_lookup).
    path === "/lookup" ||
    // Run an issue on another machine (#2104): a node's open runs and
    // worktree state for a chat, and the Hub's read and move of where an
    // issue runs (the move is the owner's).
    path === "/mesh/issue-state" || path === "/issue-run-on"
}

/** Control POSTs that act as this daemon: reload its config, switch a
 *  schedule on or off, stop or steer a running task, kill an agent process,
 *  send a message on one of its channels, or announce to the mesh. The CLI, TUI and same-host dashboard reach them over
 *  loopback; an off-box caller needs a mesh token. */
export function isControlPost(path: string): boolean {
  return path === "/reload" || path === "/api/processes/kill" ||
    path === "/send" || path === "/send/agent" || path === "/send/contact" ||
    // Heavy work books memory and disk on this node (#3026).
    path === "/api/queue/heavy" ||
    // Dropping a waiting queue entry by id (#3483).
    path === "/api/queue/cancel" ||
    // Moving a chat's session, taking one from a peer, keeping a staged
    // copy, and its lease (#3261).
    path === "/sessions/move" || path === "/sessions/receive" || path === "/sessions/stage" ||
    path === "/sessions/lease" || path === "/sessions/release" || path === "/sessions/take" ||
    // A note to the whole mesh, published in this node's name.
    path === "/mesh/announce" ||
    // A named event that can wake agents here (#1284).
    path === "/events" ||
    // A background command that wakes the agent that started it (#3881).
    path === "/background" ||
    // An agent's standing listener, which can wake it (#3194 B3).
    /^\/agents\/[^/]+\/listeners$/.test(path) ||
    // AgentX Voice's settings window: rewrites agentx.json, and speaks.
    path === "/decisions/settings" || path === "/decisions/test" || path === "/voice/settings" || path === "/voice/preview" ||
    // The orb's side model (#3942): a post is a paid model call.
    path === "/voice/side" ||
    // What a drawing on this screen shows goes into the talk's next turn (#3980).
    path === "/voice/screen" ||
    // The switches of the app's menu (#3962).
    path === "/voice/switches" || path === "/voice/switches/app" ||
    // Settings › Voice's Test opens a paid Qwen Live session (#2796).
    path === "/voice/live/test" || path === "/voice/stt-models" ||
    /^\/api\/tasks\/[^/]+\/(cancel|followup)$/.test(path) ||
    // Pausing, widening, narrowing or ending a guest mesh's grant.
    /^\/mesh\/guests\/[^/]+\/(pause|resume|end|update)$/.test(path) ||
    /^\/crons\/[^/]+\/enabled$/.test(path) ||
    // Switching a channel off or on (#1138 step B).
    /^\/channels\/[^/]+\/switch$/.test(path) ||
    // Stopping a workflow run (#788), or resuming one (#876): resume walks
    // the run and can re-run a sub-workflow step.
    /^\/workflow-runs\/[^/]+\/(cancel|resume)$/.test(path) ||
    // Stop and resume signals (#857).
    path === "/api/signals/stop" || path === "/api/signals/resume" || path === "/api/signals/drop" ||
    // Stopping every task on this node, ahead of a restart (#1271).
    path === "/api/signals/stop-all" ||
    // A peer's part of the one report for a mesh stop-all (#1328).
    path === "/api/signals/stop-all/report" ||
    // Replaying past PRs through the review gate spends model budget (#990).
    path === "/api/review-gate/replay"
}

/** POSTs only the owner may send (#2104 C-a): the mesh token lets a peer
 *  read them, never write. Moving where an issue runs, or a chat's
 *  session (#3261), is the owner's. */
export function isOwnerOnlyPost(path: string): boolean {
  return path === "/issue-run-on" || path === "/sessions/move" || path === "/sessions/take"
}

/** An owner-only POST passes from this host, or with the operator key
 *  (the Hub sends it, board-dashboard wallDaemon). Not with a mesh token. */
export function ownerPostAllowed(remoteAddress: string, operatorKeyOk: boolean): boolean {
  return LOOPBACK.has(remoteAddress) || operatorKeyOk
}

/** True when the socket peer is on this host. Used by loopback-only
 *  endpoints (e.g. the guard hook) that must never be reachable off-box. */
export function isLoopback(remoteAddress: string): boolean {
  return LOOPBACK.has(remoteAddress)
}

/** True when the caller runs on this machine: loopback, or the daemon bound
 *  to one address and calling itself on it (peer address = own address). */
export function isSameMachine(remoteAddress: string, localAddress: string): boolean {
  return LOOPBACK.has(remoteAddress) || (remoteAddress !== "" && remoteAddress === localAddress)
}

/** `live: true` on /ask (#2796) takes a slot over the agent's cap and skips
 *  the presence turn. Only the daemon's own live session may set it: a
 *  mesh peer, the phone, the widget or Siri sending it is ignored. */
export function liveAskAllowed(live: unknown, remoteAddress: string, localAddress: string): boolean {
  return live === true && isSameMachine(remoteAddress, localAddress)
}

export function decideMeshAuth(req: MeshAuthRequest): MeshAuthDecision {
  // Checked before every exemption: loopback, the no-token grace path and
  // the off switch all exist for the operator's own tools, not for pages.
  if (req.foreignBrowser) return { allowed: false, reason: "foreign-browser-origin" }
  if (req.enforcementDisabled) return { allowed: true, reason: "disabled" }
  if (LOOPBACK.has(req.remoteAddress)) return { allowed: true, reason: "loopback" }
  if (req.acceptedTokens.size === 0) return { allowed: true, reason: "no-tokens-configured" }

  const header = req.authorizationHeader || ""
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
  if (token && req.acceptedTokens.has(token)) return { allowed: true, reason: "token" }

  return { allowed: false, reason: "missing-or-invalid-token" }
}

/**
 * Who hears the live voice on GET /events (#3913): the words of a talk and
 * the speaking queue. The stream itself stays open to its other readers.
 * This machine, or an accepted mesh token; no exemption for a node with no
 * token or with the check off, since what is said is private.
 */
export function voiceFeedAllowed(req: {
  remoteAddress: string
  localAddress: string
  authorizationHeader: string
  acceptedTokens: ReadonlySet<string>
  foreignBrowser?: boolean
}): boolean {
  if (req.foreignBrowser) return false
  if (isSameMachine(req.remoteAddress, req.localAddress)) return true
  const header = req.authorizationHeader || ""
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
  return !!token && req.acceptedTokens.has(token)
}

/** True for a `voice` frame of the /events stream, one frame without its
 *  blank line. */
export function isVoiceFrame(frame: string): boolean {
  return /^event:\s*voice\s*$/m.test(frame)
}

export interface WorkspaceFileAuthRequest {
  remoteAddress: string
  authorizationHeader: string
  acceptedTokens: ReadonlySet<string>
  chatSecret?: string
  foreignBrowser?: boolean
}

/**
 * Who may read a file under /agents/:id/workspace/. A workspace can hold
 * secrets, so unlike decideMeshAuth this has no no-tokens or off-switch
 * exemption. The chat secret stays valid for chat artifact callers. Loopback
 * passes only where no chat secret is set: a node with one kept its loopback
 * callers behind it, and a local reverse proxy arrives over loopback too.
 */
export function workspaceFileAllowed(req: WorkspaceFileAuthRequest): boolean {
  const header = req.authorizationHeader || ""
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
  if (token && req.chatSecret && token === req.chatSecret) return true
  if (req.foreignBrowser) return false
  if (token && req.acceptedTokens.has(token)) return true
  return !req.chatSecret && LOOPBACK.has(req.remoteAddress)
}

export interface ChatAuthRequest {
  remoteAddress: string
  authorizationHeader: string
  acceptedTokens: ReadonlySet<string>
  chatSecret?: string
}

/**
 * Who may post to /chat, which runs a turn on the agent the caller names. A
 * node with a chat secret takes that secret and nothing else. Without one,
 * loopback or an accepted mesh token; as with workspace files there is no
 * no-tokens or off-switch exemption.
 */
export function chatAllowed(req: ChatAuthRequest): boolean {
  const header = req.authorizationHeader || ""
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : ""
  if (req.chatSecret) return token === req.chatSecret
  return LOOPBACK.has(req.remoteAddress) || (!!token && req.acceptedTokens.has(token))
}

/** Config shape this module needs. Structural so callers can pass a full
 *  DaemonConfig without this module importing it. */
export interface MeshTokenSources {
  mesh?: { peers?: Array<{ token?: string }> }
  dashboard?: { token?: string }
}

/**
 * Every token accepted on a mesh WRITE path.
 *
 * MESH_TOKEN and per-peer tokens only. `dashboard.token` is deliberately
 * NOT included: it is the most widely handled secret in the config — it
 * sits in dashboard settings and travels alongside peer entries — and
 * accepting it here made it sufficient to POST /task, /channel/send, and
 * the peer-identity forwards that make the daemon act as its own GitLab
 * and GitHub bot.
 *
 * A dashboard on the same host reaches the daemon over loopback, which
 * decideMeshAuth exempts before tokens are consulted. A dashboard on a
 * different host needs a real mesh credential instead.
 */
export function collectAcceptedMeshTokens(
  config: MeshTokenSources,
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const accepted = new Set<string>()
  if (env.MESH_TOKEN) accepted.add(env.MESH_TOKEN)
  for (const p of config.mesh?.peers || []) if (p.token) accepted.add(p.token)
  return accepted
}

/**
 * Bearer token the dashboard sends to `target` (a normalized node URL).
 *
 * The primary daemon gets dashboard.token and a configured
 * dashboard.daemons[] entry gets its own token. Without one (a peer the
 * dashboard only learned about through /mesh, or a primary with no
 * dashboard.token) it falls back to MESH_TOKEN, the credential every node
 * in the mesh accepts.
 */
export function dashboardTokenForNode(
  dashboard: { daemonUrl: string; token?: string; daemons: Array<{ url: string; token?: string }> },
  target: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const norm = (u: string) => u.replace(/\/+$/, "")
  const configured = target === norm(dashboard.daemonUrl)
    ? dashboard.token
    : dashboard.daemons.find((d) => norm(d.url) === target)?.token
  return configured || env.MESH_TOKEN || undefined
}
