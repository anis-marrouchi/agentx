// --- Move an idle session to another node (#3261 PR 1) ---
//
// The owner moves one chat's Claude Code session to a mesh peer: the
// transcript is copied there, and from then on this node sends that chat's
// runs to the peer instead of running them. Manual only; nothing moves by
// itself, and the worktree does not move.
//
// Where a chat runs is kept in .agentx/session-moves.json, not on the
// session record: that record is per day, and a move lasts until undone.

import { createHash } from "crypto"
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "fs"
import { join, resolve } from "path"

export interface SessionMove {
  agentId: string
  channel: string
  chatId: string
  /** The mesh peer the chat's runs go to. */
  node: string
  movedAt: string
}

/** What the sending node posts to the peer (POST /sessions/receive). */
export interface SessionParcel {
  agentId: string
  channel: string
  chatId: string
  sessionId: string
  model?: string
  transcript: string
  sha256: string
}

export const MAX_TRANSCRIPT_BYTES = 50 * 1024 * 1024
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const movesFile = (root: string) => resolve(root, ".agentx/session-moves.json")

export function listMoves(root = process.cwd()): SessionMove[] {
  const file = movesFile(root)
  if (!existsSync(file)) return []
  // A damaged file throws: reading it as "nothing moved" would run a moved
  // chat in two places.
  return JSON.parse(readFileSync(file, "utf-8")) as SessionMove[]
}

const sameChat = (a: SessionMove, agentId: string, channel: string, chatId: string) =>
  a.agentId === agentId && a.channel === channel && a.chatId === chatId

export function moveOf(agentId: string, channel: string, chatId: string, root = process.cwd()): SessionMove | undefined {
  return listMoves(root).find((m) => sameChat(m, agentId, channel, chatId))
}

function writeMoves(moves: SessionMove[], root: string): void {
  const file = movesFile(root)
  mkdirSync(resolve(root, ".agentx"), { recursive: true })
  writeFileSync(`${file}.tmp`, JSON.stringify(moves, null, 2))
  renameSync(`${file}.tmp`, file)
}

export function recordMove(move: SessionMove, root = process.cwd()): void {
  writeMoves([...listMoves(root).filter((m) => !sameChat(m, move.agentId, move.channel, move.chatId)), move], root)
}

/** False when the chat was not moved. */
export function clearMove(agentId: string, channel: string, chatId: string, root = process.cwd()): boolean {
  const moves = listMoves(root)
  const left = moves.filter((m) => !sameChat(m, agentId, channel, chatId))
  if (left.length === moves.length) return false
  writeMoves(left, root)
  return true
}

/** Claude Code keeps a session at <config dir>/projects/<cwd, every other
 *  character a dash>/<id>.jsonl, and resumes it only from that folder. */
export function transcriptPath(claudeDir: string, cwd: string, sessionId: string): string {
  let real = resolve(cwd)
  try { real = realpathSync(real) } catch { /* not made yet */ }
  return join(claudeDir, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`)
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex")

export interface LocalAgent { tier: string; workspace?: string }

export interface MoveDeps {
  root?: string
  agent: (id: string) => LocalAgent | undefined
  /** The Claude config folder runs use now. */
  claudeDir: () => string
  /** A run is going on this chat. */
  busy: (agentId: string, channel: string, chatId: string) => boolean
  session: (agentId: string, channel: string, chatId: string) => { sessionId?: string; model?: string }
  /** POSTs the parcel to the peer; throws with the reason when it refuses. */
  sendParcel: (node: string, parcel: SessionParcel) => Promise<void>
}

export type MoveReply = { status: number; body: Record<string, unknown> }
const refuse = (status: number, error: string): MoveReply => ({ status, body: { error } })

/** POST /sessions/move {agent, channel, chatId, to}. `to: "here"` ends a
 *  move; turns made on the peer stay on the peer. */
export async function moveSession(body: Record<string, unknown>, deps: MoveDeps): Promise<MoveReply> {
  const [agentId, channel, chatId, to] = ["agent", "channel", "chatId", "to"].map((k) => String(body[k] ?? "").trim())
  if (!agentId || !channel || !chatId || !to) return refuse(400, "give agent, channel, chatId and to")
  const root = deps.root ?? process.cwd()
  const current = moveOf(agentId, channel, chatId, root)
  if (to === "here") {
    if (!current) return refuse(409, "this chat already runs here")
    clearMove(agentId, channel, chatId, root)
    return { status: 200, body: { runsOn: "here", was: current.node } }
  }
  if (current) return refuse(409, `this chat already runs on ${current.node}; bring it back first (--here)`)
  const agent = deps.agent(agentId)
  if (!agent) return refuse(404, `no agent "${agentId}" on this computer`)
  if (agent.tier !== "claude-code" || !agent.workspace) return refuse(409, "only a claude-code agent with a workspace can be moved")
  if (deps.busy(agentId, channel, chatId)) return refuse(409, "a run is going on this chat; move it when it ends")
  const { sessionId, model } = deps.session(agentId, channel, chatId)
  if (!sessionId || !SESSION_ID.test(sessionId)) return refuse(409, "this chat has no Claude Code session to move")
  const file = transcriptPath(deps.claudeDir(), agent.workspace, sessionId)
  if (!existsSync(file)) return refuse(409, "the session's transcript is not in the agent's workspace folder (a session that ran in a task worktree cannot be moved yet)")
  const transcript = readFileSync(file, "utf-8")
  if (Buffer.byteLength(transcript) > MAX_TRANSCRIPT_BYTES) return refuse(413, "the session's transcript is over 50 MB")
  try {
    await deps.sendParcel(to, { agentId, channel, chatId, sessionId, ...(model ? { model } : {}), transcript, sha256: sha256(transcript) })
  } catch (e) {
    return refuse(502, `${to} did not take the session: ${(e as Error).message}`)
  }
  recordMove({ agentId, channel, chatId, node: to, movedAt: new Date().toISOString() }, root)
  return { status: 200, body: { runsOn: to } }
}

export interface ReceiveDeps {
  root?: string
  agent: (id: string) => LocalAgent | undefined
  claudeDir: () => string
  busy: MoveDeps["busy"]
  adopt: (agentId: string, channel: string, chatId: string, sessionId: string, model?: string) => void
}

/** POST /sessions/receive: a peer hands this node a session. */
export function receiveSession(body: Record<string, unknown>, deps: ReceiveDeps): MoveReply {
  const p = body as Partial<SessionParcel>
  const { agentId, channel, chatId, sessionId, transcript } = p
  if (![agentId, channel, chatId, sessionId, transcript].every((v) => typeof v === "string" && v)) return refuse(400, "not a session parcel")
  // The id becomes a file name.
  if (!SESSION_ID.test(sessionId!)) return refuse(400, "bad session id")
  if (sha256(transcript!) !== p.sha256) return refuse(400, "the transcript does not match its sha256")
  const agent = deps.agent(agentId!)
  if (!agent) return refuse(404, `no agent "${agentId}" there`)
  if (agent.tier !== "claude-code" || !agent.workspace) return refuse(409, "the agent there is not a claude-code agent with a workspace")
  if (deps.busy(agentId!, channel!, chatId!)) return refuse(409, "a run is going on this chat there")
  const file = transcriptPath(deps.claudeDir(), agent.workspace, sessionId!)
  mkdirSync(resolve(file, ".."), { recursive: true, mode: 0o700 })
  writeFileSync(file, transcript!, { mode: 0o600 })
  deps.adopt(agentId!, channel!, chatId!, sessionId!, typeof p.model === "string" ? p.model : undefined)
  // A session that comes back ends the move this node had recorded.
  clearMove(agentId!, channel!, chatId!, deps.root ?? process.cwd())
  return { status: 200, body: { received: sessionId } }
}
