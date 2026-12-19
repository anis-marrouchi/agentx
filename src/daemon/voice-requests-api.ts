// AgentX Voice's open-requests list, kept by the daemon (#1455).
//
// The Mac widget sends a request and moves on; its answer waits as "not
// heard" until the owner picks it from the list. Until now the widget kept
// that list in its own memory, so quitting it or restarting the daemon lost
// it, and nothing else could see what was open or heard. Here the daemon
// keeps it in SQLite, and every client reads the same rows.
//
//   GET  /voice/requests
//        {requests}: the open rows, oldest first (the order they were sent).
//        Summaries: the question, the state, heard or not, why it failed,
//        and `work`: the AgentX request its turn works on, with that
//        request's state and current plan step (#3562), or null.
//   POST /voice/requests  {agentId, question, waiting?}
//        A new row, thinking, or waiting behind another request for the
//        same agent. 201 {request}. The client then asks with
//        POST /ask {..., request: <id>}, which moves the row along.
//   GET  /voice/requests/:id
//        One row with its answer as /ask returned it ({request, reply}).
//   POST /voice/requests/:id/heard
//        Played or opened: heard from now on, on every client.
//   POST /voice/requests/:id/close  {stop?}
//        Leaves the list. A thinking agent keeps working unless `stop` is
//        true: then its voice turn is stopped. The answer of a closed row
//        still lands in History. 200 {request, stopped}.
//   POST /voice/requests/:id/reopen
//        Undo a close.
//   POST /voice/requests/:id/continue  {question, waiting?}
//        A follow-up spoken with the row picked: the same row asks again
//        with these words, not heard, instead of a new row being added.
//   POST /voice/requests/close-heard
//        Closes every heard answer and every failure. {closed}.
//
// Gated like /voice/history (isMeshGatedPath): the rows hold what was
// asked and answered out loud.
//
// The phone: a request /ask runs for one of this node's agents goes in the
// phone app's conversation with that agent (voice-phone-thread.ts), the
// row keeps that conversation's id, and heard is one state for both. A
// row heard here marks the conversation read on the phone; the phone
// opening the conversation after the answer came makes the row heard.

import type Database from "better-sqlite3"
import { randomBytes } from "crypto"
import type { Reply } from "@/daemon/voice-talk-api"
import { AppChatStore } from "@/daemon/app-chat-store"
import type { TaskStep } from "@/hub/tasks"
import { OPEN_STATES, type RequestStore } from "@/requests/store"
import { stepOf, type WallDeps } from "@/daemon/wall-api"

export type VoiceRequestState = "waiting" | "thinking" | "answered" | "failed"

export interface VoiceRequest {
  id: string
  agentId: string
  question: string
  state: VoiceRequestState
  /** When it was sent, ms since the epoch. */
  sentAt: number
  /** When it started thinking, or when its answer came back. */
  since: number
  /** Its answer, or why it failed, has been played or opened. */
  heard: boolean
  /** Why it failed, in one line. */
  error: string | null
  /** While thinking: why its turn has not started yet (the machine has no
   *  room), in one plain line. Null once the turn runs. */
  held: string | null
  /** Closed rows are not listed; a reopen brings one back. */
  closed: boolean
  /** The phone app's conversation it ran in, if any. */
  conversationId: string | null
  /** Its last turn's run id, once that turn started: the AgentX request
   *  the turn works on is found by it (#3562). */
  runId: string | null
}

/** The AgentX request a row's turn works on (#3562): its id, its state
 *  ("in_progress", "waiting_owner", "waiting_other", "needs_attention",
 *  "done", "declined", "dropped") and, while open, its current plan step
 *  in the Hub's terms (src/hub/tasks.ts currentStep). */
export interface VoiceWork { id: string; state: string; step: TaskStep | null }

export const LIMITS = {
  question: 2_000,
  /** The /ask reply kept for a row, as JSON. A voice answer is short. */
  reply: 64_000,
  error: 300,
  /** Heard rows kept in the list; the oldest beyond this close by themselves. */
  keptHeard: 8,
  /** Rows listed at most. */
  open: 50,
  /** Closed rows are forgotten after this long. */
  closedDays: 7,
} as const

/** Why a request that was thinking when the daemon stopped has no answer. */
export const RESTART_REASON = "AgentX restarted before the answer came back. Ask again."

/** `held` of a row /ask kept while the daemon drained for an upgrade
 *  (#2502): the next daemon runs it once at boot. Other `held` values are
 *  admission-queue reasons and are never replayed. */
export const HELD_UPGRADE = "upgrade"
/** How the list shows a row kept for an upgrade. */
export const UPGRADE_HELD_LINE = "Kept during an AgentX upgrade. It goes when AgentX is back."
/** A kept row older than this at boot is not sent: the moment has passed. */
export const UPGRADE_KEEP_MS = 30 * 60_000
export const UPGRADE_TOO_OLD = "Kept during an AgentX upgrade, too old to send. Ask again."

const CLIENT_KEY_RE = /^[A-Za-z0-9-]{8,64}$/

const ID_RE = /^r[a-z0-9]{8,32}$/

export function isVoiceRequestsPath(path: string): boolean {
  return path === "/voice/requests" || path.startsWith("/voice/requests/")
}

/** A row with its phone conversation's read time: heard when either says
 *  so. `read_at` is the phone's (app-chat-store.ts). */
const SELECT_ROWS = `SELECT v.*, c.read_at AS phone_read_at FROM voice_requests v
  LEFT JOIN app_chat_conversations c ON c.id = v.conversation_id`

/** Heard here, or its conversation opened on the phone after it was done. */
const HEARD_SQL = `(heard_at IS NOT NULL OR (state IN ('answered', 'failed') AND EXISTS
  (SELECT 1 FROM app_chat_conversations c WHERE c.id = voice_requests.conversation_id AND c.read_at >= voice_requests.since)))`

export class VoiceRequestStore {
  /** The phone app's conversations, in the same database. */
  readonly chats: AppChatStore

  constructor(private db: Database.Database, now = Date.now()) {
    db.exec(`CREATE TABLE IF NOT EXISTS voice_requests (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, question TEXT NOT NULL,
      state TEXT NOT NULL, sent_at INTEGER NOT NULL, since INTEGER NOT NULL,
      heard_at INTEGER, closed_at INTEGER, reply TEXT, error TEXT);
      CREATE INDEX IF NOT EXISTS voice_requests_open ON voice_requests(closed_at, sent_at)`)
    const cols = db.prepare("PRAGMA table_info(voice_requests)").all() as Array<{ name: string }>
    if (!cols.some((c) => c.name === "conversation_id")) db.exec("ALTER TABLE voice_requests ADD COLUMN conversation_id TEXT")
    if (!cols.some((c) => c.name === "held")) db.exec("ALTER TABLE voice_requests ADD COLUMN held TEXT")
    // The widget's own id for a message, so a message it sends again after
    // the daemon was down is one row, not two (#2502).
    if (!cols.some((c) => c.name === "client_key")) db.exec("ALTER TABLE voice_requests ADD COLUMN client_key TEXT")
    if (!cols.some((c) => c.name === "session")) db.exec("ALTER TABLE voice_requests ADD COLUMN session TEXT")
    if (!cols.some((c) => c.name === "run_id")) db.exec("ALTER TABLE voice_requests ADD COLUMN run_id TEXT")
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS voice_requests_client_key ON voice_requests(client_key) WHERE client_key IS NOT NULL")
    this.chats = new AppChatStore(db)
    // A row kept for an upgrade waits for replayKept(), unless it is too old.
    // Its age counts from `since`: when it was kept, or when the daemon
    // that kept it during a start hold began to stop (stampKept).
    db.prepare(`UPDATE voice_requests SET state = 'failed', error = ?, since = ?, held = NULL
      WHERE state = 'thinking' AND held = ? AND since < ?`).run(UPGRADE_TOO_OLD, now, HELD_UPGRADE, now - UPGRADE_KEEP_MS)
    // The /ask that was holding a thinking row died with the last daemon:
    // nothing will ever answer it. Say so instead of thinking forever.
    db.prepare("UPDATE voice_requests SET state = 'failed', error = ?, since = ? WHERE state = 'thinking' AND (held IS NULL OR held != ?)")
      .run(RESTART_REASON, now, HELD_UPGRADE)
    db.prepare("DELETE FROM voice_requests WHERE closed_at IS NOT NULL AND closed_at < ?")
      .run(now - LIMITS.closedDays * 24 * 60 * 60_000)
  }

  /** Open rows, oldest first. */
  list(): VoiceRequest[] {
    return (this.db.prepare(`${SELECT_ROWS} WHERE v.closed_at IS NULL
      ORDER BY v.sent_at, v.rowid LIMIT ?`).all(LIMITS.open) as any[]).map(toRequest)
  }

  get(id: string): VoiceRequest | null {
    if (!ID_RE.test(id)) return null
    const row = this.db.prepare(`${SELECT_ROWS} WHERE v.id = ?`).get(id) as any
    return row ? toRequest(row) : null
  }

  /** The answer as /ask returned it, or null. */
  reply(id: string): unknown {
    if (!ID_RE.test(id)) return null
    const row = this.db.prepare("SELECT reply FROM voice_requests WHERE id = ?").get(id) as { reply: string | null } | undefined
    if (!row?.reply) return null
    try { return JSON.parse(row.reply) } catch { return null }
  }

  /** `clientKey`: the client's own id for the message. A key already
   *  seen returns that row unchanged instead of adding a second one. */
  create(agentId: string, question: string, waiting = false, now = Date.now(), clientKey?: string): VoiceRequest {
    const key = clientKey && CLIENT_KEY_RE.test(clientKey) ? clientKey : null
    if (key) {
      const seen = this.db.prepare("SELECT id FROM voice_requests WHERE client_key = ?").get(key) as { id: string } | undefined
      if (seen) return this.get(seen.id)!
    }
    const id = `r${now.toString(36)}${randomBytes(4).toString("hex")}`
    this.db.prepare(`INSERT INTO voice_requests (id, agent_id, question, state, sent_at, since, client_key)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, agentId, question.slice(0, LIMITS.question), waiting ? "waiting" : "thinking", now, now, key)
    // Too many open: the oldest that are done leave first, never one still
    // with its agent.
    const extra = (this.db.prepare("SELECT COUNT(*) AS n FROM voice_requests WHERE closed_at IS NULL").get() as { n: number }).n - LIMITS.open
    if (extra > 0) {
      this.db.prepare(`UPDATE voice_requests SET closed_at = ? WHERE id IN (SELECT id FROM voice_requests
        WHERE closed_at IS NULL AND state IN ('answered', 'failed') ORDER BY heard_at IS NULL, sent_at LIMIT ?)`).run(now, extra)
    }
    return this.get(id)!
  }

  /** A follow-up spoken with the row picked: the row asks again with
   *  `question`, its last answer and heard gone, instead of a new row. */
  followUp(id: string, question: string, waiting = false, now = Date.now()): VoiceRequest | null {
    if (!ID_RE.test(id)) return null
    this.db.prepare(`UPDATE voice_requests SET question = ?, state = ?, since = ?,
      heard_at = NULL, reply = NULL, error = NULL, held = NULL, closed_at = NULL WHERE id = ?`)
      .run(question.slice(0, LIMITS.question), waiting ? "waiting" : "thinking", now, id)
    return this.get(id)
  }

  /** It runs in the phone's conversation `conversationId`, or in none. */
  link(id: string, conversationId: string | null): void {
    if (!ID_RE.test(id)) return
    this.db.prepare("UPDATE voice_requests SET conversation_id = ? WHERE id = ?").run(conversationId, id)
  }

  /** /ask took it: thinking from now. */
  start(id: string, now = Date.now()): void {
    if (!ID_RE.test(id)) return
    this.db.prepare("UPDATE voice_requests SET state = 'thinking', since = ? WHERE id = ? AND state IN ('waiting', 'thinking')").run(now, id)
  }

  /** Its turn waits in the admission queue: `why` is shown with the row
   *  until the turn starts or the row is settled. */
  hold(id: string, why: string): void {
    if (!ID_RE.test(id)) return
    this.db.prepare("UPDATE voice_requests SET held = ? WHERE id = ? AND state = 'thinking'").run(oneLine(why, LIMITS.error), id)
  }

  /** /ask came while the daemon drained for an upgrade: the row waits,
   *  thinking, for the next daemon to run it once. False when the row is
   *  unknown, closed or already done. */
  keepForUpgrade(id: string, session: string | null, now = Date.now()): boolean {
    if (!ID_RE.test(id)) return false
    return this.db.prepare(`UPDATE voice_requests SET state = 'thinking', held = ?, since = ?, session = ?
      WHERE id = ? AND closed_at IS NULL AND state IN ('waiting', 'thinking')`)
      .run(HELD_UPGRADE, now, session ? session.slice(0, 100) : null, id).changes === 1
  }

  /** The daemon stops: rows kept during a long start hold start their age
   *  now, so the 30 min limit counts from the switch, not from the hold. */
  stampKept(now = Date.now()): number {
    return this.db.prepare(`UPDATE voice_requests SET since = ? WHERE state = 'thinking' AND held = ? AND closed_at IS NULL`)
      .run(now, HELD_UPGRADE).changes
  }

  /** Rows kept for an upgrade, oldest first, with the session they came in. */
  keptForUpgrade(): Array<VoiceRequest & { session: string | null }> {
    return (this.db.prepare(`${SELECT_ROWS} WHERE v.state = 'thinking' AND v.held = ? AND v.closed_at IS NULL
      ORDER BY v.sent_at, v.rowid`).all(HELD_UPGRADE) as any[]).map((r) => ({ ...toRequest(r), session: r.session ?? null }))
  }

  /** Its turn started: it is no longer held. `runId`: the turn's run,
   *  which names the AgentX request it works on (#3562). */
  started(id: string, runId?: string): void {
    if (!ID_RE.test(id)) return
    if (runId) this.db.prepare("UPDATE voice_requests SET held = NULL, run_id = ? WHERE id = ?").run(runId.slice(0, 100), id)
    else this.db.prepare("UPDATE voice_requests SET held = NULL WHERE id = ?").run(id)
  }

  /** /ask answered with `status` and `body`. A 2xx without an error is an
   *  answer; anything else is a failure. Words the daemon took for the
   *  floor holder's sound (`dropped`) were never a request: the row goes. */
  settle(id: string, status: number, body: Record<string, unknown>, now = Date.now()): void {
    if (!ID_RE.test(id)) return
    if (body?.dropped) {
      this.db.prepare("DELETE FROM voice_requests WHERE id = ?").run(id)
      return
    }
    // Queued (202): the answer goes to the agent's queue, never to this row.
    const error = typeof body?.error === "string" && body.error ? body.error
      : body?.queued === true ? (typeof body.text === "string" && body.text ? body.text : "The agent was busy.") : null
    if (status >= 200 && status < 300 && !error) {
      let reply = JSON.stringify(body)
      if (reply.length > LIMITS.reply) reply = JSON.stringify({ ...body, full: null, ui: null })
      this.db.prepare("UPDATE voice_requests SET state = 'answered', since = ?, reply = ?, error = NULL, held = NULL WHERE id = ?").run(now, reply, id)
    } else {
      const why = error ?? `The daemon answered ${status}.`
      this.db.prepare("UPDATE voice_requests SET state = 'failed', since = ?, error = ?, held = NULL WHERE id = ?").run(now, oneLine(why, LIMITS.error), id)
    }
  }

  /** Played or opened. Beyond `keptHeard` heard rows, the oldest close. */
  heard(id: string, now = Date.now()): VoiceRequest | null {
    const r = this.get(id)
    if (!r) return null
    if (r.state !== "answered" && r.state !== "failed") return r
    this.db.prepare("UPDATE voice_requests SET heard_at = COALESCE(heard_at, ?) WHERE id = ?").run(now, id)
    this.readOnPhone(r, now)
    this.db.prepare(`UPDATE voice_requests SET closed_at = ? WHERE id IN (SELECT id FROM voice_requests
      WHERE closed_at IS NULL AND ${HEARD_SQL} ORDER BY sent_at DESC, rowid DESC LIMIT -1 OFFSET ?)`)
      .run(now, LIMITS.keptHeard)
    return this.get(id)
  }

  /** Closing an answer not heard yet reads it on the phone as well. */
  close(id: string, now = Date.now()): VoiceRequest | null {
    if (!ID_RE.test(id)) return null
    this.db.prepare("UPDATE voice_requests SET closed_at = COALESCE(closed_at, ?) WHERE id = ?").run(now, id)
    const r = this.get(id)
    if (r && !r.heard && (r.state === "answered" || r.state === "failed")) this.readOnPhone(r, now)
    return r
  }

  /** The row's phone conversation is read up to `now`, on its own phone.
   *  Every request to one agent shares that conversation, and the phone
   *  reads a whole conversation at once: while another open answer in it
   *  is not heard, it stays unread, so hearing one row never hears its
   *  siblings and the phone's New chip stays for the one left. */
  private readOnPhone(r: VoiceRequest, now: number): void {
    if (!r.conversationId) return
    const others = this.db.prepare(`SELECT COUNT(*) AS n FROM voice_requests WHERE conversation_id = ? AND id != ?
      AND closed_at IS NULL AND state IN ('answered', 'failed') AND NOT ${HEARD_SQL}`).get(r.conversationId, r.id) as { n: number }
    if (others.n > 0) return
    const owner = this.chats.ownerOf(r.conversationId)
    if (owner) this.chats.markRead(owner, r.conversationId, now)
  }

  reopen(id: string): VoiceRequest | null {
    if (!ID_RE.test(id)) return null
    this.db.prepare("UPDATE voice_requests SET closed_at = NULL WHERE id = ?").run(id)
    return this.get(id)
  }

  /** Every heard answer and every failure leaves. How many left. */
  closeHeard(now = Date.now()): number {
    return this.db.prepare(`UPDATE voice_requests SET closed_at = ? WHERE closed_at IS NULL
      AND ((state = 'answered' AND ${HEARD_SQL}) OR state = 'failed')`).run(now).changes
  }
}

function toRequest(r: any): VoiceRequest {
  const done = r.state === "answered" || r.state === "failed"
  const readOnPhone = done && r.phone_read_at != null && r.phone_read_at >= r.since
  return {
    id: r.id, agentId: r.agent_id, question: r.question, state: r.state,
    sentAt: r.sent_at, since: r.since, heard: r.heard_at != null || readOnPhone,
    error: r.error ?? null,
    held: r.state !== "thinking" ? null : r.held === HELD_UPGRADE ? UPGRADE_HELD_LINE : r.held ?? null,
    closed: r.closed_at != null,
    conversationId: r.conversation_id ?? null,
    runId: r.run_id ?? null,
  }
}

function oneLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

export interface VoiceRequestsDeps {
  store: VoiceRequestStore | null
  /** Is this an agent /ask can reach (here or on a mesh peer)? */
  knows: (agentId: string) => boolean
  /** Stop the request's turn: its agent's run in the request's phone
   *  conversation, else its voice turn. How many runs were stopped. */
  stop: (request: VoiceRequest) => number
  /** The AgentX request a run works on (#3562), or null: none, or only a
   *  candidate. Never throws. */
  workOf?: (runId: string) => VoiceWork | null
}

/** The AgentX request run `runId` works on, with its state and, while
 *  open, its plan step as the Tasks page and the Hub feed read it
 *  (wall-api.ts stepOf). Null: no request store, no request, or a
 *  candidate (a turn nobody follows yet). */
export function voiceWorkOf(
  reqs: { store: Pick<RequestStore, "byLink">; plans: WallDeps["plans"] } | null,
  runId: string,
): VoiceWork | null {
  const r = reqs?.store.byLink("run", runId)
  if (!r || r.state === "candidate") return null
  const open = (OPEN_STATES as readonly string[]).includes(r.state)
  return { id: r.id, state: r.state, step: open ? stepOf(r.id, reqs!.plans) : null }
}

/** Rows as GET /voice/requests lists them: each with its work (#3562). */
function withWork(rows: VoiceRequest[], workOf: VoiceRequestsDeps["workOf"]): Array<VoiceRequest & { work: VoiceWork | null }> {
  return rows.map((r) => {
    let work: VoiceWork | null = null
    if (r.runId && workOf) { try { work = workOf(r.runId) } catch { work = null } }
    return { ...r, work }
  })
}

export function handleVoiceRequests(
  deps: VoiceRequestsDeps,
  method: string,
  path: string,
  body: Record<string, unknown>,
): Reply {
  const store = deps.store
  if (!store) return { status: 503, body: { error: "sqlite not opened" } }

  if (path === "/voice/requests") {
    if (method === "GET") return { status: 200, body: { requests: withWork(store.list(), deps.workOf) } }
    if (method !== "POST") return { status: 405, body: { error: "GET or POST" } }
    const agentId = typeof body.agentId === "string" ? body.agentId.trim() : ""
    const question = typeof body.question === "string" ? body.question.trim() : ""
    if (!agentId || !question) return { status: 400, body: { error: "Send agentId and question" } }
    if (!deps.knows(agentId)) return { status: 404, body: { error: `Unknown agent: "${agentId}"` } }
    const clientKey = typeof body.clientKey === "string" ? body.clientKey : undefined
    return { status: 201, body: { request: store.create(agentId, question, body.waiting === true, Date.now(), clientKey) } }
  }

  if (path === "/voice/requests/close-heard") {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    return { status: 200, body: { closed: store.closeHeard() } }
  }

  const [, , , id, action, extra] = path.split("/")
  if (!id || extra !== undefined) return { status: 404, body: { error: "Not found" } }
  const found = store.get(id)
  if (!found) return { status: 404, body: { error: `No voice request ${id}` } }

  if (action === undefined) {
    if (method !== "GET") return { status: 405, body: { error: "GET" } }
    return { status: 200, body: { request: found, reply: store.reply(id) } }
  }
  if (method !== "POST") return { status: 405, body: { error: "POST" } }

  switch (action) {
    case "heard":
      return { status: 200, body: { request: store.heard(id) } }
    case "close": {
      // Stopping is never implied: only an explicit stop, and only while
      // the agent is still on it.
      const stopped = body.stop === true && found.state === "thinking" ? deps.stop(found) : 0
      return { status: 200, body: { request: store.close(id), stopped } }
    }
    case "reopen":
      return { status: 200, body: { request: store.reopen(id) } }
    case "continue": {
      const question = typeof body.question === "string" ? body.question.trim() : ""
      if (!question) return { status: 400, body: { error: "Send question" } }
      return { status: 200, body: { request: store.followUp(id, question, body.waiting === true) } }
    }
    default:
      return { status: 404, body: { error: "Not found" } }
  }
}
