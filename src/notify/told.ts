import { createHash } from "crypto"
import type Database from "better-sqlite3"

// --- One record of what the owner was told (#1126) ---
//
// Every message that goes to the owner's own addresses (the notification
// channels, and any private chat listed in notifications.told.addresses)
// passes one gate and leaves one row here: what was said, which item and
// request it belongs to, the channel, who sent it, and what became of it.
//
// The gate decides before anything is sent:
//
//   repeat   the same item was already told within the window, on any
//            channel: not told again. An item is its key: the daemon's
//            (request:<id>:attention, digest), or what the caller names
//            (send:<key>). A notice without one (the daemon's own,
//            agentx notify) is keyed by its text for up to 20 h, so a
//            script that sends the same alarm every hour is told about
//            once a day. An agent's answer has no key: never a repeat.
//   digest   a nag ("not finished", "disk low", "channel down") waits for
//            the daily digest, which folds every waiting one into a line.
//   capped   (#2467 item 6, the owner's attention budget) past
//            notifications.told.dailyCap messages in 24 hours, a message
//            waits for the next digest like a nag (outcome digest), so the
//            day's rest reaches him as one or two batched lists
//            (approvals.digest.time, secondTime). The digest folds the
//            same item told several times into one name.
//   send     anything else. Focus and calls still hold it (notify()).
//
// Urgent messages always go. The record is the base for "did he get it?"
// (#1138 step B, notify/reach.ts): a row that went out moves from sent to
// seen (the phone app's read mark, the Desk showing its request) and to
// answered (a reply in its request's chat, its card decided).
//
// Record only (#1936, owner mediator phase 0): the owner's chats with
// agents listed in notifications.told.record get a row for each message
// that went out, outcome `recorded`, so the number (notify/unanswered.ts)
// sees them. Those rows never pass the gate: no repeat check, no digest,
// never urgent, never on the reach ladder. A row's `reply` flag says the
// daemon knows it answered the owner's own message; old rows read false.
//
// Told by another agent (#3188): before an agent's own send to an owner
// address or a recorded chat, `alreadyTold` looks at what went out to the
// owner in the repeat window from any other sender. The same file, or
// near-same words, and the send is refused with who told him and when,
// unless the agent says it is new. An agent repeating itself is left
// alone, as above.

export type TellKind = "notice" | "nag"
export type TellOutcome = "sent" | "held" | "digest" | "repeat" | "failed" | "recorded"
/** Where a row that went out stands: sent, seen by the owner, answered. */
export type TellState = "sent" | "seen" | "answered"

/** What a caller says about a message to the owner. All optional: a bare
 *  message on an owner channel is a notice keyed by its text. */
export interface TellMeta {
  /** The item it is about. Same key, same item, whatever the channel. */
  key?: string
  /** The open request it belongs to (requests, #356). */
  requestId?: string
  kind?: TellKind
  /** Goes now: no repeat check, no digest. */
  urgent?: boolean
  /** Who is telling: an agent id, or a daemon part (requests, watchers). */
  from?: string
  /** Without a key, the text is the key: only for notices (the daemon's
   *  own, `agentx notify`), never for an agent's answer, which may well
   *  say the same thing twice on purpose. */
  textKey?: boolean
  /** Daemon-set: the message answers the owner's own message. A reply is
   *  not an interruption (#1936). Never taken from a caller's body. */
  reply?: boolean
  /** The agent says the message is new, though another agent told the
   *  owner something like it (#3188): no told-by-another check. */
  new?: boolean
}

export interface ToldRow {
  id: number
  at: number
  key: string
  requestId: string | null
  kind: TellKind
  channel: string
  chatId: string
  from: string | null
  title: string
  text: string
  outcome: TellOutcome
  digestedAt: number | null
  /** Sent as urgent: the reach ladder may send it once more (reach.ts). */
  urgent: boolean
  /** When the owner saw it, and how ("phone", "desk", "reply"). */
  seenAt: number | null
  seenVia: string | null
  /** When the owner answered it, and how ("reply", "desk", "card"). */
  answeredAt: number | null
  answeredVia: string | null
  /** When it was sent on to the next channel, unseen. */
  escalatedAt: number | null
  /** On an escalation: the row it carries on. */
  escalationOf: number | null
  /** sent → seen → answered, for a row that went out. */
  state: TellState
  /** It answered the owner's own message (#1936). Old rows: false. */
  reply: boolean
  /** The file it carried, as a short hash of its address (#3188). */
  media: string | null
}

export interface TellSettings {
  enabled: boolean
  repeatWindowHours: number
  channels: string[]
  addresses: string[]
  digestNags: boolean
  /** The owner's chats with agents, "channel:chatId": each message that
   *  goes out there is recorded, never gated (#1936). Unset: none. */
  record?: string[]
  /** A daily digest can go out (on, with a destination). False: a nag is
   *  sent at once, or it would never reach anyone. Unset: true. */
  digestAvailable?: boolean
  /** At most this many messages reach the owner in 24 hours; past it they
   *  wait for the digest (#2467 item 6). Urgent ones and answers to his
   *  own messages always go and are not counted. 0 or unset: no cap. */
  dailyCap?: number
  /** Told by another agent (#3188): on refuses the send, shadow only logs
   *  it, off skips the check. Unset: on. */
  otherAgents?: "on" | "shadow" | "off"
}

export const DEFAULT_TELL_SETTINGS: TellSettings = {
  enabled: true, repeatWindowHours: 24, channels: ["push", "ntfy"], addresses: [], digestNags: true, record: [], dailyCap: 15, otherAgents: "on",
}

/** Share of distinct words two messages must have in common to be the
 *  same news (#3188). */
export const SAME_WORDS = 0.6
/** Fewer distinct words than this and a message is too short to compare:
 *  "Done, merged." from two agents is two answers. */
export const SAME_WORDS_MIN = 8

/** The distinct words of a message, lower case, 3 letters or more. */
export function wordSet(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._/-]*/gu) ?? []).filter((w) => w.length >= 3))
}

/** Words two messages share, over the words either has (0 to 1). Null
 *  when either is too short to compare. */
export function sameWords(a: string, b: string): number | null {
  const x = wordSet(a)
  const y = wordSet(b)
  if (x.size < SAME_WORDS_MIN || y.size < SAME_WORDS_MIN) return null
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both)
}

/** A file's key: a short hash of its address (a URL or a path). */
export function mediaKey(url: string | undefined | null): string | null {
  const u = url?.trim()
  return u ? createHash("sha256").update(u).digest("hex").slice(0, 24) : null
}

/** What another agent already told the owner (#3188). */
export interface ToldBefore {
  row: ToldRow
  why: "file" | "words"
  /** The share of words in common, for "words". */
  score?: number
}

/** The answer an agent gets for a send refused as told before (#3188). */
export class ToldBeforeError extends Error {
  constructor(readonly before: ToldBefore) {
    const at = new Date(before.row.at).toISOString().slice(11, 16)
    const what = before.why === "file" ? "the same file" : `${Math.round((before.score ?? 0) * 100)}% the same words`
    super(`Not sent: the owner was already told this by ${before.row.from ?? "another sender"} at ${at} UTC on ${before.row.channel} (${what}). `
      + "If your message has news he does not have yet, send it again with new: true.")
    this.name = "ToldBeforeError"
  }
}

/** A text shorter than this is not its own key: "Done." twice in a day is
 *  two answers, not a repeat. */
export const TEXT_KEY_MIN = 40
/** Longest a text alone keeps an item told. */
export const TEXT_WINDOW_HOURS = 20
/** Days a row of the record is kept. */
export const TOLD_KEEP_DAYS = 90
const TEXT_MAX = 2000
const HOUR = 3_600_000

/** The item a message is about. Null: it has none, and is never a repeat. */
export function tellKey(meta: TellMeta, title: string, text: string): string | null {
  if (meta.key?.trim()) return meta.key.trim().slice(0, 200)
  // A request id says which request a notice belongs to, not which notice
  // it is: "step blocked" and "plan finished" are two things to tell.
  if (!meta.textKey) return null
  const words = `${title}\n${text}`.replace(/\s+/g, " ").trim().toLowerCase()
  if (words.length < TEXT_KEY_MIN) return null
  return `text:${createHash("sha256").update(words).digest("hex").slice(0, 24)}`
}

/** The title and the rest of a message as channels carry it: push and
 *  ntfy take the title from the first line. */
export function splitTitle(text: string): { title: string; body: string } {
  const at = text.indexOf("\n")
  return at < 0 ? { title: text.trim(), body: "" } : { title: text.slice(0, at).trim(), body: text.slice(at + 1).trim() }
}

export function ensureToldTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_told (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      item_key TEXT NOT NULL,
      request_id TEXT,
      kind TEXT NOT NULL,
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      sender TEXT,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      outcome TEXT NOT NULL,
      digested_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_owner_told_key_at ON owner_told(item_key, at);
    CREATE INDEX IF NOT EXISTS idx_owner_told_at ON owner_told(at);
    CREATE INDEX IF NOT EXISTS idx_owner_told_digest ON owner_told(outcome, digested_at);
  `)
  // #1138 step B: did it land. Additive: old rows read as sent, unseen.
  const have = new Set((db.prepare("PRAGMA table_info(owner_told)").all() as Array<{ name: string }>).map((c) => c.name))
  for (const [col, type] of REACH_COLUMNS) {
    if (have.has(col)) continue
    try {
      db.exec(`ALTER TABLE owner_told ADD COLUMN ${col} ${type}`)
    } catch (e: any) {
      // The daemon and the dashboard share the file: the other one may
      // have added it a moment ago.
      if (!/duplicate column/i.test(String(e?.message))) throw e
    }
  }
}

const REACH_COLUMNS: Array<[string, string]> = [
  ["urgent", "INTEGER NOT NULL DEFAULT 0"],
  ["seen_at", "INTEGER"], ["seen_via", "TEXT"],
  ["answered_at", "INTEGER"], ["answered_via", "TEXT"],
  ["escalated_at", "INTEGER"], ["escalation_of", "INTEGER"],
  // #1936: a send that answers the owner. Old rows read as not a reply.
  ["reply", "INTEGER NOT NULL DEFAULT 0"],
  // #3188: the file a message carried. Old rows: none.
  ["media", "TEXT"],
]

function toRow(r: any): ToldRow {
  return {
    id: r.id, at: r.at, key: r.item_key, requestId: r.request_id ?? null, kind: r.kind, channel: r.channel, chatId: r.chat_id,
    from: r.sender ?? null, title: r.title, text: r.text, outcome: r.outcome, digestedAt: r.digested_at ?? null,
    urgent: r.urgent === 1, seenAt: r.seen_at ?? null, seenVia: r.seen_via ?? null,
    answeredAt: r.answered_at ?? null, answeredVia: r.answered_via ?? null,
    escalatedAt: r.escalated_at ?? null, escalationOf: r.escalation_of ?? null,
    state: r.answered_at != null ? "answered" : r.seen_at != null ? "seen" : "sent",
    reply: r.reply === 1,
    media: r.media ?? null,
  }
}

/** The fields a new row is written with. */
export type NewToldRow = Omit<ToldRow, "id" | "digestedAt" | "urgent" | "seenAt" | "seenVia" | "answeredAt" | "answeredVia" | "escalatedAt" | "escalationOf" | "state" | "reply" | "media">
  & { urgent?: boolean; escalationOf?: number | null; reply?: boolean; media?: string | null }

export class ToldLedger {
  constructor(private db: Database.Database) {
    ensureToldTable(db)
  }

  add(row: NewToldRow): number {
    return Number(this.db.prepare(
      `INSERT INTO owner_told (at, item_key, request_id, kind, channel, chat_id, sender, title, text, outcome, urgent, escalation_of, reply, media)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      row.at, row.key, row.requestId, row.kind, row.channel, row.chatId, row.from, row.title.slice(0, 300), row.text.slice(0, TEXT_MAX), row.outcome,
      row.urgent ? 1 : 0, row.escalationOf ?? null, row.reply ? 1 : 0, row.media ?? null,
    ).lastInsertRowid)
  }

  get(id: number): ToldRow | null {
    const r = this.db.prepare("SELECT * FROM owner_told WHERE id = ?").get(id)
    return r ? toRow(r) : null
  }

  setOutcome(id: number, outcome: TellOutcome): void {
    this.db.prepare("UPDATE owner_told SET outcome = ? WHERE id = ?").run(outcome, id)
  }

  /** The last time this item reached the owner, or was put in the digest
   *  (unless `digest` is false: no digest will carry it), since `since`.
   *  A failed send does not count: it never arrived. */
  lastTold(key: string, since: number, digest = true): ToldRow | null {
    const r = this.db.prepare(
      `SELECT * FROM owner_told WHERE item_key = ? AND at >= ? AND outcome IN ('sent', 'held'${digest ? ", 'digest'" : ""}) ORDER BY at DESC LIMIT 1`,
    ).get(key, since)
    return r ? toRow(r) : null
  }

  /** Messages that reached the owner since `since` and count against the
   *  daily cap: sent or held, not urgent, not an answer to him, not a
   *  digest (#2467 item 6). */
  budgetUsed(since: number): number {
    return (this.db.prepare(
      `SELECT COUNT(*) AS n FROM owner_told WHERE at >= ? AND outcome IN ('sent', 'held') AND urgent = 0 AND reply = 0 AND item_key NOT LIKE 'digest:%'`,
    ).get(since) as { n: number }).n
  }

  /** Nags waiting for the digest, oldest first. */
  waitingForDigest(limit = 500): ToldRow[] {
    return this.db.prepare("SELECT * FROM owner_told WHERE outcome = 'digest' AND digested_at IS NULL ORDER BY at LIMIT ?").all(limit).map(toRow)
  }

  waitingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM owner_told WHERE outcome = 'digest' AND digested_at IS NULL").get() as { n: number }).n
  }

  markDigested(ids: number[], at: number): void {
    const mark = this.db.prepare("UPDATE owner_told SET digested_at = ? WHERE id = ?")
    this.db.transaction(() => { for (const id of ids) mark.run(at, id) })()
  }

  /** Rows since `since`, newest first. */
  since(since: number, limit = 200): ToldRow[] {
    return this.db.prepare("SELECT * FROM owner_told WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?").all(since, limit).map(toRow)
  }

  /** How many of each outcome since `since`: the before/after figure. */
  counts(since: number): Record<TellOutcome, number> {
    const out: Record<TellOutcome, number> = { sent: 0, held: 0, digest: 0, repeat: 0, failed: 0, recorded: 0 }
    for (const r of this.db.prepare("SELECT outcome, COUNT(*) AS n FROM owner_told WHERE at >= ? GROUP BY outcome").all(since) as Array<{ outcome: TellOutcome; n: number }>) {
      out[r.outcome] = r.n
    }
    return out
  }

  /** Of the rows that went out since `since` (sent, or held and sent
   *  later): how many are still only sent, seen, answered (#1138 step B). */
  states(since: number): Record<TellState, number> {
    const r = this.db.prepare(
      `SELECT SUM(CASE WHEN answered_at IS NULL AND seen_at IS NULL THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN answered_at IS NULL AND seen_at IS NOT NULL THEN 1 ELSE 0 END) AS seen,
              SUM(CASE WHEN answered_at IS NOT NULL THEN 1 ELSE 0 END) AS answered
       FROM owner_told WHERE at >= ? AND outcome IN ('sent', 'held')`,
    ).get(since) as { sent: number | null; seen: number | null; answered: number | null }
    return { sent: r.sent ?? 0, seen: r.seen ?? 0, answered: r.answered ?? 0 }
  }

  /** The rows the number reads (#1936): what went out since `since`,
   *  oldest first. Kept-back and failed rows never reached him. */
  wentOut(since: number): ToldRow[] {
    return this.db.prepare(
      "SELECT * FROM owner_told WHERE at >= ? AND outcome IN ('sent', 'held', 'recorded') ORDER BY at, id",
    ).all(since).map(toRow)
  }

  /** Delete rows older than `before`. */
  prune(before: number): number {
    return this.db.prepare("DELETE FROM owner_told WHERE at < ?").run(before).changes
  }
}

export interface TellDecision {
  verdict: "send" | "repeat" | "digest"
  key: string | null
  /** The digest verdict came from the daily cap, not from a nag. */
  capped?: boolean
  /** The row written for it; for send, update it with the outcome. */
  rowId: number
}

/** The one gate. Synchronous, no I/O beyond the ledger. */
export class OwnerGate {
  constructor(
    private ledger: ToldLedger,
    private settings: () => TellSettings,
    private now: () => number = Date.now,
  ) {}

  /** Is this address the owner's own? */
  isOwnerAddress(channel: string, chatId: string): boolean {
    const s = this.settings()
    if (!s.enabled) return false
    return s.channels.includes(channel) || s.addresses.includes(`${channel}:${chatId}`)
  }

  /** Decide, and record the decision. A send is recorded as sent at once
   *  and corrected with `outcome` once known. */
  decide(msg: { channel: string; chatId: string; title: string; text: string; media?: string | null }, meta: TellMeta = {}): TellDecision {
    const s = this.settings()
    const now = this.now()
    const key = tellKey(meta, msg.title, msg.text)
    const kind: TellKind = meta.kind ?? "notice"
    // A text is its own key for less than a day: a report that goes out
    // daily with the same words is not taken for a repeat of yesterday's.
    const windowMs = (key?.startsWith("text:") ? Math.min(s.repeatWindowHours, TEXT_WINDOW_HOURS) : s.repeatWindowHours) * HOUR
    // A nag kept for the digest counts as told only while a digest can
    // still carry it: switched off since, it was never told.
    const digestWaits = s.digestNags && s.digestAvailable !== false
    let verdict: TellDecision["verdict"] = "send"
    if (!meta.urgent && key && this.ledger.lastTold(key, now - windowMs, digestWaits)) verdict = "repeat"
    else if (!meta.urgent && kind === "nag" && digestWaits) verdict = "digest"
    // The attention budget (#2467 item 6): past the cap, the rest of the
    // day waits for the digest. Only where a digest can carry it, and never
    // an urgent message or an answer to the owner's own message.
    let capped = false
    if (verdict === "send" && !meta.urgent && !meta.reply && (s.dailyCap ?? 0) > 0 && s.digestAvailable !== false
      && this.ledger.budgetUsed(now - 24 * HOUR) >= s.dailyCap!) {
      verdict = "digest"
      capped = true
    }
    const rowId = this.ledger.add({
      at: now, key: key ?? `once:${now}`, requestId: meta.requestId ?? null,
      kind, channel: msg.channel, chatId: msg.chatId, from: meta.from ?? null, title: msg.title, text: msg.text,
      outcome: verdict === "send" ? "sent" : verdict, urgent: meta.urgent === true, reply: meta.reply === true, media: msg.media ?? null,
    })
    return { verdict, key, rowId, ...(capped ? { capped } : {}) }
  }

  /** Told by another agent (#3188): what went out to the owner within the
   *  repeat window, from a sender other than `meta.from`, that carried the
   *  same file or near-same words. Null when nothing did, when the address
   *  is not the owner's, or when the check does not apply: no sending
   *  agent, an answer to his own message, urgent, or marked new. */
  alreadyTold(msg: { channel: string; chatId: string; text: string; media?: string | null }, meta: TellMeta = {}): ToldBefore | null {
    const s = this.settings()
    if ((s.otherAgents ?? "on") === "off" || !meta.from || meta.reply || meta.urgent || meta.new) return null
    if (!this.isOwnerAddress(msg.channel, msg.chatId) && !this.isRecordAddress(msg.channel, msg.chatId)) return null
    let best: ToldBefore | null = null
    for (const row of this.ledger.wentOut(this.now() - s.repeatWindowHours * HOUR)) {
      if (!row.from || row.from === meta.from) continue
      if (msg.media && row.media === msg.media) return { row, why: "file" }
      const score = sameWords(msg.text, `${row.title}\n${row.text}`)
      if (score !== null && score >= SAME_WORDS && (!best || score > (best.score ?? 0))) best = { row, why: "words", score }
    }
    return best
  }

  /** Refuse with who told him when `alreadyTold` finds it and the check is
   *  on; log it either way. */
  checkOtherAgents(msg: { channel: string; chatId: string; text: string; media?: string | null }, meta: TellMeta, log: (line: string) => void): void {
    const before = this.alreadyTold(msg, meta)
    if (!before) return
    const err = new ToldBeforeError(before)
    if ((this.settings().otherAgents ?? "on") === "shadow") {
      log(`[told] would refuse ${meta.from} -> ${msg.channel}:${msg.chatId} (shadow): ${err.message}`)
      return
    }
    log(`[told] refused ${meta.from} -> ${msg.channel}:${msg.chatId}: told by ${before.row.from} (row ${before.row.id}, ${before.why})`)
    throw err
  }

  /** Is this one of the owner's chats with agents that is only recorded?
   *  An owner address is gated instead, so it is never both. */
  isRecordAddress(channel: string, chatId: string): boolean {
    const s = this.settings()
    if (!s.enabled || this.isOwnerAddress(channel, chatId)) return false
    return (s.record ?? []).includes(`${channel}:${chatId}`)
  }

  /** Record a message that went out to a record-only chat (#1936): one
   *  row, its own item, outcome `recorded`. Nothing is decided: no repeat
   *  check, no digest, never urgent. Null when the chat is not listed. */
  record(msg: { channel: string; chatId: string; title: string; text: string; media?: string | null }, meta: { from?: string; reply?: boolean } = {}): number | null {
    if (!this.isRecordAddress(msg.channel, msg.chatId)) return null
    const now = this.now()
    return this.ledger.add({
      at: now, key: `record:${now}:${++this.recordedCount}`, requestId: null, kind: "notice",
      channel: msg.channel, chatId: msg.chatId, from: meta.from ?? null, title: msg.title, text: msg.text,
      outcome: "recorded", urgent: false, reply: meta.reply === true, media: msg.media ?? null,
    })
  }

  private recordedCount = 0

  outcome(rowId: number, outcome: TellOutcome): void {
    this.ledger.setOutcome(rowId, outcome)
  }

  /** The digest line for every nag waiting, and how to clear them once
   *  the digest went out. Null when none waits. */
  digestLine(): { line: string; ids: number[] } | null {
    const rows = this.ledger.waitingForDigest()
    if (!rows.length) return null
    // The same item kept back twice is one name in the line, its newest
    // words (#2467 item 6); every row is cleared once the digest went.
    // A row with no item of its own (once:<time>) is always its own.
    const byItem = new Map<string, ToldRow>()
    for (const r of rows) byItem.set(r.key.startsWith("once:") ? `row:${r.id}` : r.key, r)
    return { line: nagLine([...byItem.values()]), ids: rows.map((r) => r.id) }
  }

  markDigested(ids: number[]): void {
    this.ledger.markDigested(ids, this.now())
  }

  /** What the owner was told since `since`: counts by outcome, and the
   *  newest rows. */
  report(since: number, limit = 50): { counts: Record<TellOutcome, number>; landed: Record<TellState, number>; waitingForDigest: number; items: ToldRow[] } {
    return { counts: this.ledger.counts(since), landed: this.ledger.states(since), waitingForDigest: this.ledger.waitingCount(), items: this.ledger.since(since, limit) }
  }

  /** Drop rows older than `days`. */
  prune(days: number): number {
    return this.ledger.prune(this.now() - days * 24 * HOUR)
  }
}

/** The `told` of a /send body, as far as a caller may set it: what the
 *  message is about, never that it already passed the gate. */
export function toldOfBody(v: unknown, agentId?: unknown): TellMeta & { passed?: boolean; rowId?: number } {
  const o = v && typeof v === "object" ? v as Record<string, unknown> : {}
  const s = (x: unknown, max: number) => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : undefined)
  const kind = o.kind === "nag" || o.kind === "notice" ? o.kind : undefined
  const from = s(o.from, 100) ?? s(agentId, 100)
  // A caller's key lives in its own space: it cannot name the daemon's
  // items (digest:<day>, request:<id>:attention) and so silence them.
  return {
    ...(s(o.key, 190) ? { key: `send:${s(o.key, 190)}` } : {}),
    ...(s(o.requestId, 100) ? { requestId: s(o.requestId, 100) } : {}),
    ...(kind ? { kind } : {}),
    ...(o.urgent === true ? { urgent: true } : {}),
    ...(o.textKey === true ? { textKey: true } : {}),
    ...(o.new === true ? { new: true } : {}),
    ...(from ? { from } : {}),
  }
}

/** "12 notices held for this digest: Not finished ×9 (Check the invoices
 *  batch, Compare hosting plans, …); Mac disk low ×3." One line. */
export function nagLine(rows: Array<Pick<ToldRow, "title">>, maxGroups = 5, maxNames = 3): string {
  // Grouped by what comes before the first ": " of the title ("Not
  // finished: <headline>"), each group naming its first few items.
  const groups = new Map<string, { count: number; names: string[] }>()
  for (const r of rows) {
    const [head, ...rest] = r.title.split(": ")
    const name = rest.join(": ").trim()
    const g = groups.get(head.trim()) ?? { count: 0, names: [] }
    g.count++
    if (name && !g.names.includes(name)) g.names.push(name)
    groups.set(head.trim(), g)
  }
  const sorted = [...groups.entries()].sort((a, b) => b[1].count - a[1].count)
  const parts = sorted.slice(0, maxGroups).map(([head, { count, names }]) => {
    const list = names.length ? ` (${names.slice(0, maxNames).join(", ")}${names.length > maxNames ? ", …" : ""})` : ""
    return `${head}${count > 1 ? ` ×${count}` : ""}${list}`
  })
  const more = sorted.length > maxGroups ? `; ${sorted.length - maxGroups} more kinds` : ""
  return `${rows.length} notice${rows.length === 1 ? "" : "s"} held for this digest: ${parts.join("; ")}${more}.`
}
