// --- Move a session to another node (#3261) ---
//
// The owner moves one chat's Claude Code session to a mesh peer: the
// transcript is copied there, and from then on this node sends that chat's
// runs to the peer instead of running them. Manual only.
//
// PR 2: a chat that ran in a task worktree moves with its files
// (session-worktree.ts). An agent with `stageSessionsTo: <peer>` sends a
// copy of each chat's session to that peer after every turn ("staged":
// kept there, not used). On the peer, `agentx sessions take` makes a staged
// copy live, for when this node is asleep. A lease on the peer says which
// node runs the chat, so a chat never runs on both: this node checks it
// before a run when its last staging is older than LEASE_MS.
//
// Files under .agentx/ (not on the session record: that one is per day):
//   session-moves.json    chats this node sends to a peer
//   session-leases.json   chats staged or moved to this node: who runs them
//   session-stage/        the staged copies this node keeps for peers
//   session-staged.json   chats this node stages on a peer, and until when
//                         its own lease is known to hold

import { execFileSync } from "child_process"
import { createHash } from "crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "fs"
import { join, resolve } from "path"
import type { WorktreeParcel } from "./session-worktree"

export interface SessionMove {
  agentId: string
  channel: string
  chatId: string
  /** The mesh peer the chat's runs go to. */
  node: string
  movedAt: string
}

/** What the sending node posts to the peer (/sessions/receive, /sessions/stage). */
export interface SessionParcel {
  agentId: string
  channel: string
  chatId: string
  sessionId: string
  model?: string
  transcript: string
  sha256: string
  /** The task worktree the session ran in, when not the agent's workspace. */
  worktree?: WorktreeParcel
  /** The sending node's name: the lease holder while the copy is staged. */
  from?: string
}

/** Who runs a chat, as the node that keeps its staged or moved copy sees it. */
export interface SessionLease {
  agentId: string
  channel: string
  chatId: string
  holder: string
  /** Goes up by one on every change of holder. */
  fence: number
  renewedAt: string
}

/** A chat this node stages on a peer. */
interface StagedHere {
  agentId: string
  channel: string
  chatId: string
  node: string
  fence: number
  /** Until then this node runs the chat without asking the peer. */
  validUntil: number
}

export const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024
/** How long a staging holds the lease: the sender trusts it this long from
 *  before it sent; the peer takes the chat only after it, from its receipt. */
export const LEASE_MS = 10 * 60_000
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Chat = { agentId: string; channel: string; chatId: string }
const sameChat = (a: Chat, agentId: string, channel: string, chatId: string) =>
  a.agentId === agentId && a.channel === channel && a.chatId === chatId

// A damaged file throws: reading it as empty could run a chat in two places.
function readList<T>(root: string, name: string): T[] {
  const file = resolve(root, ".agentx", name)
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) as T[] : []
}

function writeList<T>(root: string, name: string, list: T[]): void {
  const file = resolve(root, ".agentx", name)
  mkdirSync(resolve(root, ".agentx"), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(list, null, 2))
  renameSync(`${file}.tmp`, file)
}

function putChat<T extends Chat>(root: string, name: string, row: T): void {
  writeList(root, name, [...readList<T>(root, name).filter((m) => !sameChat(m, row.agentId, row.channel, row.chatId)), row])
}

function dropChat(root: string, name: string, agentId: string, channel: string, chatId: string): boolean {
  const list = readList<Chat>(root, name)
  const left = list.filter((m) => !sameChat(m, agentId, channel, chatId))
  if (left.length === list.length) return false
  writeList(root, name, left)
  return true
}

const findChat = <T extends Chat>(root: string, name: string, agentId: string, channel: string, chatId: string) =>
  readList<T>(root, name).find((m) => sameChat(m, agentId, channel, chatId))

export const listMoves = (root = process.cwd()) => readList<SessionMove>(root, "session-moves.json")
export const moveOf = (agentId: string, channel: string, chatId: string, root = process.cwd()) =>
  findChat<SessionMove>(root, "session-moves.json", agentId, channel, chatId)
export const recordMove = (move: SessionMove, root = process.cwd()) => putChat(root, "session-moves.json", move)
/** False when the chat was not moved. */
export const clearMove = (agentId: string, channel: string, chatId: string, root = process.cwd()) =>
  dropChat(root, "session-moves.json", agentId, channel, chatId)
export const leaseOf = (agentId: string, channel: string, chatId: string, root = process.cwd()) =>
  findChat<SessionLease>(root, "session-leases.json", agentId, channel, chatId)

function setLease(root: string, chat: Chat, holder: string, fence: number): SessionLease {
  const lease = { agentId: chat.agentId, channel: chat.channel, chatId: chat.chatId, holder, fence, renewedAt: new Date().toISOString() }
  putChat(root, "session-leases.json", lease)
  return lease
}

const stageFile = (root: string, chat: Chat) =>
  resolve(root, ".agentx/session-stage", `${createHash("sha256").update(`${chat.agentId}\n${chat.channel}\n${chat.chatId}`).digest("hex").slice(0, 32)}.json`)

/** Claude Code keeps a session at <config dir>/projects/<cwd, every other
 *  character a dash>/<id>.jsonl, and resumes it only from that folder. */
export function transcriptPath(claudeDir: string, cwd: string, sessionId: string): string {
  let real = resolve(cwd)
  try { real = realpathSync(real) } catch { /* not made yet */ }
  return join(claudeDir, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
}

/** The session's transcript: in the workspace's folder, else in whichever
 *  folder has it (a task worktree), the newest. */
export function findTranscript(claudeDir: string, workspace: string, sessionId: string): string | undefined {
  const own = transcriptPath(claudeDir, workspace, sessionId)
  if (existsSync(own)) return own
  const projects = join(claudeDir, "projects")
  if (!existsSync(projects)) return undefined
  return readdirSync(projects)
    .map((d) => join(projects, d, `${sessionId}.jsonl`))
    .filter((f) => existsSync(f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
}

/** The folder the session last ran in: the newest `cwd` of its transcript. */
export function sessionCwd(transcript: string): string | undefined {
  const lines = transcript.split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"cwd"')) continue
    try {
      const cwd = (JSON.parse(lines[i]) as { cwd?: unknown }).cwd
      if (typeof cwd === "string" && cwd) return cwd
    } catch { /* a partial line */ }
  }
  return undefined
}

const real = (p: string) => { try { return realpathSync(p) } catch { return resolve(p) } }
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex")

export interface LocalAgent { tier: string; workspace?: string }

export type MoveReply = { status: number; body: Record<string, unknown> }
const refuse = (status: number, error: string): MoveReply => ({ status, body: { error } })

/** Posts to a peer: its status and JSON answer. Throws when it cannot be reached. */
export type PeerPost = (node: string, path: string, body: Record<string, unknown>) => Promise<MoveReply>

/** Thrown by a PeerPost that gave up before sending anything (the node is
 *  no mesh peer, or is known to be down): nothing can have arrived there. */
export class NotSentError extends Error {}

export interface ParcelDeps {
  root?: string
  agent: (id: string) => LocalAgent | undefined
  /** The Claude config folder runs use now. */
  claudeDir: () => string
  /** A run is going on this chat. */
  busy: (agentId: string, channel: string, chatId: string) => boolean
  session: (agentId: string, channel: string, chatId: string) => { sessionId?: string; model?: string }
  /** A snapshot of the task worktree the session ran in (snapshotWorktree). */
  snapshot: (dir: string) => Promise<WorktreeParcel | { error: string }>
}

/** The chat's session, ready to send, or why it cannot go. */
export async function buildParcel(agentId: string, channel: string, chatId: string, deps: ParcelDeps): Promise<SessionParcel | MoveReply> {
  const agent = deps.agent(agentId)
  if (!agent) return refuse(404, `no agent "${agentId}" on this computer`)
  if (agent.tier !== "claude-code" || !agent.workspace) return refuse(409, "only a claude-code agent with a workspace can be moved")
  const { sessionId, model } = deps.session(agentId, channel, chatId)
  if (!sessionId || !SESSION_ID.test(sessionId)) return refuse(409, "this chat has no Claude Code session to move")
  const file = findTranscript(deps.claudeDir(), agent.workspace, sessionId)
  if (!file) return refuse(409, "the session's transcript was not found on this computer")
  const transcript = readFileSync(file, "utf-8")
  if (Buffer.byteLength(transcript) > MAX_TRANSCRIPT_BYTES) return refuse(413, "the session's transcript is over 50 MB")
  const parcel: SessionParcel = { agentId, channel, chatId, sessionId, ...(model ? { model } : {}), transcript, sha256: sha256(transcript) }
  const cwd = sessionCwd(transcript)
  if (cwd && real(cwd) !== real(agent.workspace)) {
    if (!existsSync(join(cwd, ".git"))) return refuse(409, `the session ran in ${cwd}, which is neither the agent's workspace nor a git worktree`)
    const wt = await deps.snapshot(cwd)
    if ("error" in wt) return refuse(409, `the session's worktree cannot be sent: ${wt.error}`)
    parcel.worktree = wt
  }
  return parcel
}

export interface MoveDeps extends ParcelDeps {
  /** This node's name in the mesh. */
  self: string
  post: PeerPost
}

const errorOf = (r: MoveReply) => String(r.body.error ?? `it answered ${r.status} (is it on a version that takes sessions?)`)

/** POST /sessions/move {agent, channel, chatId, to, force?}. `to: "here"`
 *  ends a move: the peer gives the lease back first, unless `force` (the
 *  peer is gone for good), which also forgets this chat's staging. Turns
 *  made on the peer stay on the peer. */
export async function moveSession(body: Record<string, unknown>, deps: MoveDeps): Promise<MoveReply> {
  const [agentId, channel, chatId, to] = ["agent", "channel", "chatId", "to"].map((k) => String(body[k] ?? "").trim())
  if (!agentId || !channel || !chatId || !to) return refuse(400, "give agent, channel, chatId and to")
  const root = deps.root ?? process.cwd()
  const chat = { agentId, channel, chatId }
  const current = moveOf(agentId, channel, chatId, root)
  if (to === "here") {
    if (body.force === true) {
      const staged = dropChat(root, "session-staged.json", agentId, channel, chatId)
      if (!clearMove(agentId, channel, chatId, root) && !staged) return refuse(409, "this chat already runs here")
      return { status: 200, body: { runsOn: "here", was: current?.node ?? "a staged copy", forced: true } }
    }
    if (!current) return refuse(409, "this chat already runs here")
    let r: MoveReply
    try {
      r = await deps.post(current.node, "/sessions/release", { ...chat, to: deps.self })
    } catch (e) {
      return refuse(502, `${current.node} could not be reached to give the chat back: ${(e as Error).message}. If it is gone for good, add --force`)
    }
    if (r.status !== 200) return refuse(502, `${current.node} did not give the chat back: ${errorOf(r)}`)
    clearMove(agentId, channel, chatId, root)
    return { status: 200, body: { runsOn: "here", was: current.node } }
  }
  if (current) return refuse(409, `this chat already runs on ${current.node}; bring it back first (--here)`)
  if (deps.busy(agentId, channel, chatId)) return refuse(409, "a run is going on this chat; move it when it ends")
  const parcel = await buildParcel(agentId, channel, chatId, deps)
  if (!("sessionId" in parcel)) return parcel
  let r: MoveReply
  try {
    r = await deps.post(to, "/sessions/receive", { ...parcel })
  } catch (e) {
    return refuse(502, `${to} did not take the session: ${(e as Error).message}`)
  }
  if (r.status !== 200) return refuse(502, `${to} did not take the session: ${errorOf(r)}`)
  recordMove({ agentId, channel, chatId, node: to, movedAt: new Date().toISOString() }, root)
  dropChat(root, "session-staged.json", agentId, channel, chatId)
  return { status: 200, body: { runsOn: to, ...(parcel.worktree ? { worktree: parcel.worktree.branch } : {}) } }
}

export interface ReceiveDeps {
  root?: string
  /** This node's name in the mesh. */
  self: string
  agent: (id: string) => LocalAgent | undefined
  claudeDir: () => string
  busy: ParcelDeps["busy"]
  adopt: (agentId: string, channel: string, chatId: string, sessionId: string, model?: string) => void
  /** Makes the parcel's worktree on this node: its folder, or why not. */
  restore: (agentId: string, worktree: WorktreeParcel) => Promise<{ dir: string } | { error: string }>
}

/** Why a parcel is not one this node can take, or null. */
function parcelRefusal(p: Partial<SessionParcel>, deps: Pick<ReceiveDeps, "agent">): MoveReply | null {
  if (![p.agentId, p.channel, p.chatId, p.sessionId, p.transcript].every((v) => typeof v === "string" && v)) return refuse(400, "not a session parcel")
  // The id becomes a file name.
  if (!SESSION_ID.test(p.sessionId!)) return refuse(400, "bad session id")
  if (sha256(p.transcript!) !== p.sha256) return refuse(400, "the transcript does not match its sha256")
  const w = p.worktree
  if (w && ![w.repo, w.leaf, w.branch, w.head, w.snapshot].every((v) => typeof v === "string" && v)) return refuse(400, "not a worktree parcel")
  if (w && (/[/\\]|^\.\.?$/.test(w.leaf) || !/^[0-9a-f]{40,64}$/.test(w.head) || !/^[0-9a-f]{40,64}$/.test(w.snapshot))) return refuse(400, "bad worktree name or commit")
  if (w && !branchNameOk(w.branch)) return refuse(400, "bad worktree branch")
  const agent = deps.agent(p.agentId!)
  if (!agent) return refuse(404, `no agent "${p.agentId}" there`)
  if (agent.tier !== "claude-code" || !agent.workspace) return refuse(409, "the agent there is not a claude-code agent with a workspace")
  return null
}

function branchNameOk(branch: string): boolean {
  if (branch.startsWith("-")) return false
  try {
    execFileSync("git", ["check-ref-format", "--branch", branch], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

/** Makes a parcel live here: its worktree, its transcript in that folder,
 *  and the chat's session. */
async function place(p: SessionParcel, deps: ReceiveDeps): Promise<MoveReply | null> {
  let folder = deps.agent(p.agentId)!.workspace!
  if (p.worktree) {
    const made = await deps.restore(p.agentId, p.worktree)
    if ("error" in made) return refuse(409, `the worktree could not be made there: ${made.error}`)
    folder = made.dir
  }
  const file = transcriptPath(deps.claudeDir(), folder, p.sessionId)
  mkdirSync(resolve(file, ".."), { recursive: true, mode: 0o700 })
  writeFileSync(file, p.transcript, { mode: 0o600 })
  deps.adopt(p.agentId, p.channel, p.chatId, p.sessionId, typeof p.model === "string" ? p.model : undefined)
  return null
}

/** POST /sessions/receive: a peer hands this node a session to run now. */
export async function receiveSession(body: Record<string, unknown>, deps: ReceiveDeps): Promise<MoveReply> {
  const p = body as Partial<SessionParcel>
  const bad = parcelRefusal(p, deps)
  if (bad) return bad
  const chat = { agentId: p.agentId!, channel: p.channel!, chatId: p.chatId! }
  if (deps.busy(chat.agentId, chat.channel, chat.chatId)) return refuse(409, "a run is going on this chat there")
  const root = deps.root ?? process.cwd()
  const failed = await place(p as SessionParcel, deps)
  if (failed) return failed
  const lease = setLease(root, chat, deps.self, (leaseOf(chat.agentId, chat.channel, chat.chatId, root)?.fence ?? 0) + 1)
  rmSync(stageFile(root, chat), { force: true })
  // A session that comes back ends the move this node had recorded.
  clearMove(chat.agentId, chat.channel, chat.chatId, root)
  return { status: 200, body: { received: p.sessionId, fence: lease.fence } }
}

/** POST /sessions/stage: a peer keeps a copy of a chat here after a turn.
 *  Refused once this node runs the chat (it was taken here). */
export function stageSession(body: Record<string, unknown>, deps: Pick<ReceiveDeps, "root" | "agent">): MoveReply {
  const p = body as Partial<SessionParcel>
  const bad = parcelRefusal(p, deps)
  if (bad) return bad
  if (typeof p.from !== "string" || !p.from) return refuse(400, "say which node stages it (from)")
  const root = deps.root ?? process.cwd()
  const chat = { agentId: p.agentId!, channel: p.channel!, chatId: p.chatId! }
  const lease = leaseOf(chat.agentId, chat.channel, chat.chatId, root)
  if (lease && lease.holder !== p.from) return { status: 409, body: { error: `this chat runs on ${lease.holder} now`, holder: lease.holder, fence: lease.fence } }
  const file = stageFile(root, chat)
  mkdirSync(resolve(file, ".."), { recursive: true, mode: 0o700 })
  writeFileSync(`${file}.tmp`, JSON.stringify(p), { mode: 0o600 })
  renameSync(`${file}.tmp`, file)
  const kept = setLease(root, chat, p.from, lease?.fence ?? 1)
  return { status: 200, body: { staged: p.sessionId, fence: kept.fence } }
}

const chatOf = (body: Record<string, unknown>) => {
  const [agentId, channel, chatId] = ["agentId", "channel", "chatId"].map((k) => String(body[k] ?? body[k === "agentId" ? "agent" : k] ?? "").trim())
  return agentId && channel && chatId ? { agentId, channel, chatId } : null
}

/** POST /sessions/lease {agentId, channel, chatId, from}: who runs the chat.
 *  The holder asking renews it. */
export function readLease(body: Record<string, unknown>, root = process.cwd()): MoveReply {
  const chat = chatOf(body)
  if (!chat) return refuse(400, "give agentId, channel and chatId")
  const lease = leaseOf(chat.agentId, chat.channel, chat.chatId, root)
  if (!lease) return refuse(404, "no lease for this chat here")
  const now = lease.holder === body.from ? setLease(root, chat, lease.holder, lease.fence) : lease
  return { status: 200, body: { holder: now.holder, fence: now.fence } }
}

/** POST /sessions/release {agentId, channel, chatId, to}: the node that
 *  moved the chat here runs it again. */
export function releaseSession(body: Record<string, unknown>, deps: { root?: string; self: string; busy: ParcelDeps["busy"] }): MoveReply {
  const chat = chatOf(body)
  const to = String(body.to ?? "").trim()
  if (!chat || !to) return refuse(400, "give agentId, channel, chatId and to")
  const root = deps.root ?? process.cwd()
  const lease = leaseOf(chat.agentId, chat.channel, chat.chatId, root)
  if (lease && lease.holder !== deps.self) return refuse(409, `this chat runs on ${lease.holder}, not here`)
  if (deps.busy(chat.agentId, chat.channel, chat.chatId)) return refuse(409, "a run is going on this chat here; try again when it ends")
  const kept = setLease(root, chat, to, (lease?.fence ?? 0) + 1)
  return { status: 200, body: { holder: to, fence: kept.fence } }
}

/** POST /sessions/take {agent, channel, chatId, force?}: the owner, on this
 *  node, makes a staged copy live here, for when the node that ran the chat
 *  is asleep. Refused while that node answers or its lease holds, unless
 *  `force`. */
export async function takeSession(body: Record<string, unknown>, deps: ReceiveDeps & { reachable: (node: string) => boolean; now?: () => number }): Promise<MoveReply> {
  const chat = chatOf(body)
  if (!chat) return refuse(400, "give agent, channel and chatId")
  const root = deps.root ?? process.cwd()
  const file = stageFile(root, chat)
  const lease = leaseOf(chat.agentId, chat.channel, chat.chatId, root)
  if (lease?.holder === deps.self) return refuse(409, "this chat already runs here")
  if (!existsSync(file) || !lease) return refuse(404, "no staged copy of this chat here")
  const force = body.force === true
  if (!force && deps.reachable(lease.holder)) return refuse(409, `${lease.holder} is on: move the chat from there (agentx sessions move ... --to ${deps.self})`)
  const left = Date.parse(lease.renewedAt) + LEASE_MS - (deps.now ?? Date.now)()
  if (!force && left > 0) return refuse(409, `${lease.holder} ran this chat less than ${LEASE_MS / 60_000} minutes ago; try again in ${Math.ceil(left / 60_000)} min`)
  if (deps.busy(chat.agentId, chat.channel, chat.chatId)) return refuse(409, "a run is going on this chat here")
  const p = JSON.parse(readFileSync(file, "utf-8")) as SessionParcel
  const failed = await place(p, deps)
  if (failed) return failed
  const kept = setLease(root, chat, deps.self, lease.fence + 1)
  rmSync(file, { force: true })
  return { status: 200, body: { runsOn: deps.self, was: lease.holder, fence: kept.fence, stagedAt: lease.renewedAt } }
}

// --- On the node that stages ---

export interface StageDeps extends ParcelDeps {
  self: string
  post: PeerPost
  now?: () => number
  log?: (line: string) => void
}

/** After a turn: sends the chat's session to `node` to keep. Learns there
 *  when the peer took the chat meanwhile: the chat is then recorded as
 *  moved there. */
export async function stageAfterTurn(node: string, chat: Chat, deps: StageDeps): Promise<void> {
  const root = deps.root ?? process.cwd()
  const { agentId, channel, chatId } = chat
  if (moveOf(agentId, channel, chatId, root)) return
  const before = findChat<StagedHere>(root, "session-staged.json", agentId, channel, chatId)
  const parcel = await buildParcel(agentId, channel, chatId, deps)
  if (!("sessionId" in parcel)) {
    deps.log?.(`[sessions] ${agentId} ${channel}: not staged on ${node}: ${parcel.body.error}`)
    return
  }
  // Recorded before it is sent: a copy may arrive even when its answer
  // does not, and from then on the peer may take the chat.
  const fresh = !before || before.node !== node
  if (fresh) putChat(root, "session-staged.json", { ...chat, node, fence: 0, validUntil: 0 })
  const sentAt = (deps.now ?? Date.now)()
  let r: MoveReply
  try {
    r = await deps.post(node, "/sessions/stage", { ...parcel, from: deps.self })
  } catch (e) {
    // Never sent: no copy can be there, so the new row would only stop
    // this chat's runs. Sent with no answer: the row stays.
    if (fresh && e instanceof NotSentError) {
      if (before) putChat(root, "session-staged.json", before)
      else dropChat(root, "session-staged.json", agentId, channel, chatId)
    }
    deps.log?.(`[sessions] ${agentId} ${channel}: not staged on ${node}: ${(e as Error).message}`)
    return
  }
  if (r.status === 200) {
    putChat(root, "session-staged.json", { ...chat, node, fence: Number(r.body.fence) || 0, validUntil: sentAt + LEASE_MS })
    return
  }
  if (r.status === 409 && typeof r.body.holder === "string" && r.body.holder !== deps.self) {
    tookOver(root, chat, r.body.holder)
    deps.log?.(`[sessions] ${agentId} ${channel}: ${r.body.holder} took this chat; its runs go there now. The turn that just ran here is not on ${r.body.holder}.`)
    return
  }
  deps.log?.(`[sessions] ${agentId} ${channel}: not staged on ${node}: ${errorOf(r)}`)
}

function tookOver(root: string, chat: Chat, node: string): void {
  recordMove({ ...chat, node, movedAt: new Date().toISOString() }, root)
  dropChat(root, "session-staged.json", chat.agentId, chat.channel, chat.chatId)
}

export type RunGate = { run: true } | { movedTo: string } | { error: string }

/** Before a run of a chat on this node: whether it may run here. A chat
 *  whose lease here names another node does not. A chat staged on a peer
 *  runs without asking while its lease holds; after that the peer is asked,
 *  and when it cannot answer the run is refused, since it may have taken
 *  the chat. */
export async function runGate(chat: Chat, deps: { root?: string; self: string; post: PeerPost; now?: () => number }): Promise<RunGate> {
  const root = deps.root ?? process.cwd()
  const { agentId, channel, chatId } = chat
  const lease = leaseOf(agentId, channel, chatId, root)
  if (lease && lease.holder !== deps.self) return { error: `This chat runs on ${lease.holder}, not on this computer.` }
  const staged = findChat<StagedHere>(root, "session-staged.json", agentId, channel, chatId)
  const now = (deps.now ?? Date.now)()
  if (!staged || staged.validUntil > now) return { run: true }
  let r: MoveReply
  try {
    r = await deps.post(staged.node, "/sessions/lease", { ...chat, from: deps.self })
  } catch (e) {
    return { error: `This chat is staged on ${staged.node}, which could not be reached to check that it did not take the chat: ${(e as Error).message}. Try again when it is on, or run: agentx sessions move ${agentId} ${channel} <chat id> --here --force` }
  }
  if (r.status === 404) {
    dropChat(root, "session-staged.json", agentId, channel, chatId)
    return { run: true }
  }
  if (r.status !== 200) return { error: `${staged.node} did not say who runs this chat: ${errorOf(r)}` }
  if (r.body.holder === deps.self) {
    putChat(root, "session-staged.json", { ...staged, fence: Number(r.body.fence) || staged.fence, validUntil: now + LEASE_MS })
    return { run: true }
  }
  tookOver(root, chat, String(r.body.holder))
  return { movedTo: String(r.body.holder) }
}
