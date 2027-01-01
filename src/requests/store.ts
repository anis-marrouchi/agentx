import { recordGateEvent } from "@/gates/events"
import { recordSignal, type SignalKind } from "@/improve/signals"
import { extractUiDirective } from "@/channels/ui-directive"
import type Database from "better-sqlite3"
import { ensureColumns, PERSON_COLUMNS } from "@/storage/sqlite"
import { readCloseWhen, type CloseWhen } from "./checkers"
import { parseRef } from "./checkers/issue"
import type { Proof } from "./promise"
import type { QaFilter, QaRecord, QaVerdict } from "./qa"
import type { GoalRequest, GoalSummary, RequestGoal } from "./goals"
import { readStanding, type StandingOrder } from "./standing"
import { projectOf } from "./project"
import { labelWork } from "./label-store"
import { ensureRequestProjection } from "./projection"
import { dueCounts, dueHistory, ensureDueRecord, writeDue, type DueCounts, type DueTime } from "./due-record"
import { readOrigin, writeOrigin } from "@/jobs/origin-row"
import { withOriginId, type RootInitiator } from "@/a2a/initiator"
import { transition } from "@/jobs/transition"
import { logger } from "@/utils/logger"

// --- Open requests: what a person asked for that is not finished (#356) ---
//
// One row per request a person made to an agent, kept until someone closes
// it. A turn from a person starts as a `candidate`; it becomes an open
// request when the turn leaves work behind (a delegation, a failure, a
// restart) or the agent says so. A candidate whose turn simply answered
// and ended is deleted.
//
// The store is plain sqlite in .agentx/db.sqlite. Every call is one small
// synchronous statement: nothing here calls a model or waits on I/O.

export type OpenState = "in_progress" | "waiting_owner" | "waiting_other" | "needs_attention"
export type ClosedState = "done" | "declined" | "dropped"
export type RequestState = "candidate" | OpenState | ClosedState

export const OPEN_STATES: readonly OpenState[] = ["in_progress", "waiting_owner", "waiting_other", "needs_attention"]
export const CLOSED_STATES: readonly ClosedState[] = ["done", "declined", "dropped"]
/** `by` of a close the owner made (dashboard, CLI outside an agent run,
 *  a card or chat answer): never checked against the owner's words. */
export const OWNER_BY = "owner"
/** SQL: the row is not a standing order. */
const NOT_STANDING = "standing IS NULL"

export type LinkKind = "run" | "step_run" | "delegation" | "card" | "workflow" | "watcher" | "comment" | HomeLinkKind

/** The channel of a post the owner wrote on the Wall (#1355). */
export const WALL_CHANNEL = "wall"

/** Longest owner comment kept on a request (#1316). */
export const COMMENT_MAX = 4000
/** Longest batch of line comments from the Hub's Diff view (#2102): kept
 *  whole as the comment, the owner's note and the reopen note. Only that
 *  route passes it; every other caller keeps COMMENT_MAX / TEXT_MAX. */
export const DIFF_BATCH_MAX = 16000

/** Where the work of a request lives (#394): the issue, idea file,
 *  approval, ERP record or Desk card the agent named. The latest is kept
 *  in two columns; every home but a Desk card is also a request link, so
 *  one request keeps all its homes and byLink traces an issue back to its
 *  request. Links are unique per (kind, ref): when two requests land on
 *  one issue, the link stays with the first, the column holds both. A Desk
 *  card is a column only: "card" links are approval cards (tracker). */
export const HOME_KINDS = ["issue", "idea", "approval", "erp", "card"] as const
export type HomeKind = (typeof HOME_KINDS)[number]
export const HOME_LINK_KINDS = ["issue", "idea", "approval", "erp"] as const
export type HomeLinkKind = (typeof HOME_LINK_KINDS)[number]
export interface RequestHome { kind: HomeKind; link: string }
export const HOME_LINK_MAX = 500

/** What the last run of a loop's checker said (#1039). */
/** `held`: met, but the owner-words check already judged this same detail
 *  a mismatch (close-proof.ts, Part B). `proof_missing`: met, but the
 *  deliverables named in the owner's words have no proof link yet, and
 *  `requests.closeProof.mode` is `block`. */
export type VerifyState = "verified" | "unverified" | "failed" | "held" | "proof_missing"

/** One proof link the agent gave for one deliverable (close-proof.ts). */
export interface DeliverableProof { deliverable: string; link: string; at: number }

/** The kinds of reason a decline or drop can name (#2082). */
export const CLOSE_KINDS = ["superseded"] as const
export type CloseKind = (typeof CLOSE_KINDS)[number]

/** owner_check while the owner is asked whether a close as superseded
 *  stands (#2082), and once that ask has moved on. */
export const OWNER_ASKED = "asked"
export const OWNER_ANSWERED = "answered"

/** Who a loop is owed to: the owner, an agent id, or a known person id. */
export const OWED_TO_OWNER = "owner"

export interface RequestRecord {
  id: string
  state: RequestState
  channel: string
  chatId: string
  sender: string | null
  /** The known person who asked (people, #384), when the sender is one. */
  person: string | null
  agentId: string
  /** The request in the person's words. */
  text: string
  createdAt: number
  /** Last time anything happened under this request. */
  updatedAt: number
  /** Last time its state changed (#1100): what the Desk shows as "changed".
   *  A run starting or ending is activity, not a change. Null on rows from
   *  before the column. */
  stateChangedAt: number | null
  /** Why it needs attention, in words. */
  attentionReason: string | null
  /** When the owner was told it needs attention. Told once. */
  notifiedAt: number | null
  /** What the owner is being asked, while waiting on them. */
  question: string | null
  closedAt: number | null
  /** Link to the proof of a finished request (PR, issue, message, deploy). */
  evidence: string | null
  /** Why it was declined or dropped. */
  closeReason: string | null
  /** What kind of reason a decline or drop gave (#2082): "superseded",
   *  newer work or a later word of the owner replaced it, with the link
   *  to that kept in `proof`. Null: a plain reason. Unset on hand-built
   *  rows. */
  closeKind?: CloseKind | null
  /** Who closed it: OWNER_BY, an agent id, or what closed it on its own
   *  ("plan", "settle", "home", ...). Null for closes before it was kept. */
  closedBy: string | null
  /** The owner-words check of a close not made by the owner
   *  (owner-check.ts): pending, match, mismatch, unclear or skipped. */
  ownerCheck: string | null
  ownerCheckNote: string | null
  /** What the owner last wrote on it (a reply, or a note with a hand-off). */
  ownerNote: string | null
  /** That note was given to the agent in a pick-up: it is not said again. */
  noteSaid: boolean
  /** The agent it was asked of, once the owner handed it on. The chat it
   *  was asked in is that agent's: another agent may not be able to write
   *  there (#481). Null: never handed on. */
  askedAgent: string | null
  /** Where the work lives, once the agent named it (#394). */
  home: RequestHome | null
  // --- The open loop (#1039). Null on requests from before it. ---
  /** Who it is owed to: "owner", an agent id, or a known person id. A
   *  request from the owner's turn is owed to its sender. */
  owedTo: string | null
  /** An agent's promise (action promise), not a turn of the owner's. */
  promise: boolean
  /** When it is due, epoch ms. Past it, the loop is stalled. */
  dueAt: number | null
  /** Who wrote `dueAt` (#3340): an agent id, "owner" or "daemon". Null:
   *  not recorded. Not the doer: the time is a guess (due-record.ts). */
  dueBy: string | null
  /** What proves it is finished: the checker the requests check runs. */
  closeWhen: CloseWhen | null
  /** When the checker last ran, and what it said. */
  checkedAt: number | null
  verifiedAt: number | null
  verifyState: VerifyState | null
  /** The checker's last words: its evidence, or why it could not say. */
  verifyDetail: string | null
  /** What the agent said the work is when it accepted (#1048): its kind
   *  (code, research…) and its estimate in minutes. Kept for the plan
   *  gate and for audit. */
  work: string | null
  estimateMinutes: number | null
  /** The first `work` and `estimateMinutes` the agent declared. A later
   *  accept can change the two above; these stay, so a change of mind
   *  after a refused accept shows in the audit. */
  firstWork: string | null
  firstEstimateMinutes: number | null
  // --- What it is, for the owner's eyes (#1126). Null until written. ---
  /** A few words that say what the request is: the title of its card,
   *  its push and its Desk line. The owner's own words stay in `text`. */
  headline: string | null
  /** The one thing needed from the owner, or "nothing, just so you know". */
  need: string | null
  /** Who wrote them: the agent, or the daemon's one model call when the
   *  agent did not. An agent's words are never replaced by the model's. */
  headlineBy: "agent" | "model" | null
  /** When the daemon last asked the model for a headline, across restarts. */
  headlineTriedAt: number | null
  /** How many times it asked (#3017): a failed call is tried again, a
   *  few times, spaced out. */
  headlineTries: number
  // --- One Promise (#1138 D). Null on requests from before it. ---
  /** Who owes it when it is not its agent: "owner" for a decision card. */
  owedBy: string | null
  /** The typed proof it closed with: a link, a test, an output or a check. */
  proof: Proof | null
  /** The wiki fact its close wrote (`agentx wiki facts show <id>`). */
  factId: string | null
  // --- QA sign-off (#1188). Null on requests from before it. ---
  /** When it was last marked as needing QA. Null: not marked. */
  qaRequestedAt: number | null
  /** The latest verdict, with who gave it and when. */
  qa: QaRecord | null
  // --- Goal (#1168). Null: the request names none. ---
  /** The goal the agent said it serves when it accepted. */
  goal: RequestGoal | null
  /** When the requests check sent it back to its agent on its own, after
   *  a usage limit or a restart stopped it (#1542). Once per request. */
  resentAt: number | null
  // --- Proof per deliverable (close-proof.ts). Unset on hand-built rows. ---
  /** When the owner-words check last gave its verdict. */
  ownerCheckAt?: number | null
  /** How many times the owner-words check reopened it (#2056). */
  ownerReopens?: number
  /** When the owner (or the resend) last sent it back to its agent. */
  sentBackAt?: number | null
  /** What the owner's words ask for, read once by the model. Null: not
   *  read yet. "unreadable": three reads failed; it counts as one. */
  deliverables?: string[] | "unreadable" | null
  /** The proof links the agent gave, oldest first. */
  deliverableProofs?: DeliverableProof[]
  /** When the agent was told which deliverables need a link. Once. */
  proofAskedAt?: number | null
  /** When the close_proof_missing signal was written. Once. */
  proofSignalledAt?: number | null
  /** A standing order: its rhythm, the number that proves it
   *  and its cron. Only the owner closes it. Null: an ordinary request. */
  standing?: StandingOrder | null
  /** The project it belongs to (#2587): a forge path such as
   *  `group/project` or a project slug. Null: "No project". Filled at
   *  creation when the request clearly names one; anyone can move it. */
  project?: string | null
}

/** Where an issue's runs go (#2104): a mesh peer's name, or LOCAL_PLACEMENT
 *  for this node, who chose it and when. */
export interface Placement { node: string; setBy: string; setAt: number }
export interface LeftBehind { node: string; pushedSha: string | null; setBy: string; setAt: number }

/** "Back to this Mac": an explicit choice of this node, which a mapping
 *  does not take over. */
export const LOCAL_PLACEMENT = "local"

const PROOF_KIND_NAMES: readonly string[] = ["link", "test", "output", "check"]

/** A stored proof, or null when there is none or it does not read. */
export function readProof(raw: unknown): Proof | null {
  if (typeof raw !== "string" || !raw) return null
  try {
    const p = JSON.parse(raw)
    return p && PROOF_KIND_NAMES.includes(p.kind) && typeof p.value === "string" && typeof p.ranAt === "number" ? p : null
  } catch {
    return null
  }
}

/** The first web link in an answer: what a delegate gave as its proof
 *  (a PR, an issue, a deploy page). Null when it gave none. */
export function firstLink(text: string): string | null {
  const m = /https?:\/\/[^\s<>"'`]+/i.exec(text ?? "")
  if (!m) return null
  let link = m[0].replace(/[.,;:!?\]*_]+$/, "")
  // A closing parenthesis is the link's own only when it opened one.
  while (link.endsWith(")") && (link.match(/\(/g)?.length ?? 0) < (link.match(/\)/g)?.length ?? 0)) link = link.slice(0, -1).replace(/[.,;:!?\]*_]+$/, "")
  return link
}

export const TEXT_MAX = 4000
const REASON_MAX = 500
/** A met check's evidence (closeVerified): a matched note's link and its
 *  first 600 characters fit (#885). close-proof cuts the same. */
export const CHECK_EVIDENCE_MAX = 1000

/** Creates the tables when missing. Named, not numbered, so it cannot
 *  clash with a migration number another branch claimed. */
export function ensureRequestTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS requests (
      id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      sender TEXT,
      agent_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      attention_reason TEXT,
      notified_at INTEGER,
      question TEXT,
      closed_at INTEGER,
      evidence TEXT,
      close_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_requests_state_created ON requests(state, created_at);
    CREATE INDEX IF NOT EXISTS idx_requests_chat ON requests(agent_id, channel, chat_id, created_at);
    CREATE TABLE IF NOT EXISTS request_links (
      request_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (kind, ref),
      FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_request_links_request ON request_links(request_id);
    CREATE TABLE IF NOT EXISTS request_verdicts (
      request_id TEXT NOT NULL,
      verdict TEXT NOT NULL,
      by_agent TEXT NOT NULL,
      at INTEGER NOT NULL,
      note TEXT,
      FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_request_verdicts_request ON request_verdicts(request_id, at);
    -- Where an issue's runs go (#2104 B2): one row per issue chat, written
    -- from the Hub. Never pruned, and no request row is needed for it: a
    -- chat has many request rows, and those come and go.
    CREATE TABLE IF NOT EXISTS issue_placements (
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      node TEXT NOT NULL,
      set_by TEXT NOT NULL,
      set_at INTEGER NOT NULL,
      PRIMARY KEY (channel, chat_id)
    );
    -- Work left on a node an issue was moved away from while that node was
    -- offline (#2104 Q4): the issue is never placed there again until the
    -- owner drops the row. Never pruned.
    CREATE TABLE IF NOT EXISTS issue_left_behind (
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      node TEXT NOT NULL,
      pushed_sha TEXT,
      set_by TEXT NOT NULL,
      set_at INTEGER NOT NULL,
      PRIMARY KEY (channel, chat_id, node)
    );
  `)
  ensureColumns(db, "requests", PERSON_COLUMNS)
  ensureColumns(db, "requests", [["state_changed_at", "INTEGER"]])
  // How a delegation ended, and the link its answer gave (#1138).
  ensureColumns(db, "request_links", [["ended", "TEXT"], ["ended_at", "INTEGER"], ["proof", "TEXT"]])
  // Who a delegation went to (#1522): a later one to the same agent that
  // came back done is the retry of one that failed.
  ensureColumns(db, "request_links", [["agent", "TEXT"]])
  // The words a hand-back came back with (#2122 review C5): what its
  // proof link is checked against, never the request's headline.
  ensureColumns(db, "request_links", [["answer", "TEXT"]])
  // When the owner last sent it back (reply, hand-off, pick-up, reopen,
  // #1522): a home closed before that does not close it.
  ensureColumns(db, "requests", [["sent_back_at", "INTEGER"]])
  // When the requests check resent it on its own (#1542): once, ever.
  ensureColumns(db, "requests", [["resent_at", "INTEGER"]])
  // When the requests check pushed a promise that fell due (#1908): once
  // per due time, so one the owner hands on afterwards gets the quiet time.
  ensureColumns(db, "requests", [["due_pushed_at", "INTEGER"]])
  // The due time that push was for (#1912). Code from before the push does
  // not clear `due_pushed_at` when it sets a new due time, so the mark alone
  // would hide that due time after a rollback; a due time that differs from
  // this one is not pushed yet.
  ensureColumns(db, "requests", [["due_pushed_for", "INTEGER"]])
  // The due time the missed-PR follow-up ran for (#2279): the lead is
  // woken once per due time, 15 min after the agent was.
  ensureColumns(db, "requests", [["pr_lead_for", "INTEGER"]])
  // Whether that push woke the agent (#2291 C1): 0 when nothing could, so
  // the lead is not told it was. NULL (older rows) reads as woken.
  ensureColumns(db, "requests", [["due_push_woken", "INTEGER"]])
  // The due time a promise's agent was woken ahead of, and the due time
  // its grace ran out for (retro:01M7ZMDDWBC76VKP5NXF9CE9ZY): once each
  // per due time, so a new due time is woken and raised again.
  ensureColumns(db, "requests", [["lead_woken_for", "INTEGER"]])
  ensureColumns(db, "requests", [["grace_raised_for", "INTEGER"]])
  // The hand-back a no-proof ask was for: the end time of the
  // newest delegation that came back done. Its agent is woken once per
  // hand-back, not at every check.
  ensureColumns(db, "requests", [["handback_asked_for", "INTEGER"]])
  // When the requests check asked its agent for a due time it lacked:
  // once, ever.
  ensureColumns(db, "requests", [["due_asked_at", "INTEGER"]])
  // The owner-words check (owner-check.ts): who closed it, and whether
  // what was closed matches what the owner asked.
  ensureColumns(db, "requests", [["closed_by", "TEXT"], ["owner_check", "TEXT"], ["owner_check_at", "INTEGER"], ["owner_check_note", "TEXT"]])
  // Added after the first version: a database that already has the table
  // gets the columns here.
  const cols = db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>
  for (const [name, type] of [["pickup_at", "INTEGER"], ["owner_note", "TEXT"], ["note_said", "INTEGER"], ["asked_agent", "TEXT"], ["home_kind", "TEXT"], ["home_link", "TEXT"],
    ["owed_to", "TEXT"], ["promise", "INTEGER"], ["due_at", "INTEGER"], ["close_when", "TEXT"], ["checked_at", "INTEGER"],
    ["verified_at", "INTEGER"], ["verify_state", "TEXT"], ["verify_detail", "TEXT"],
    ["work", "TEXT"], ["estimate_minutes", "REAL"], ["first_work", "TEXT"], ["first_estimate_minutes", "REAL"],
    ["headline", "TEXT"], ["need", "TEXT"], ["headline_by", "TEXT"], ["headline_tried_at", "INTEGER"], ["headline_tries", "INTEGER"],
    ["owed_by", "TEXT"], ["proof", "TEXT"], ["fact_id", "TEXT"],
    ["qa_requested_at", "INTEGER"], ["qa_verdict", "TEXT"], ["qa_by", "TEXT"], ["qa_at", "INTEGER"], ["qa_note", "TEXT"],
    ["goal_id", "TEXT"], ["goal_title", "TEXT"],
    ["deliverables", "TEXT"], ["deliverable_proofs", "TEXT"], ["proof_asked_at", "INTEGER"], ["proof_signalled_at", "INTEGER"],
    ["standing", "TEXT"], ["owner_reopens", "INTEGER"], ["close_kind", "TEXT"], ["project", "TEXT"]]) {
    if (cols.some((c) => c.name === name)) continue
    try {
      db.exec(`ALTER TABLE requests ADD COLUMN ${name} ${type}`)
    } catch (e: any) {
      // Daemon and dashboard starting together: the other one added it first.
      if (!/duplicate column name/i.test(String(e?.message))) throw e
    }
  }
  // A push made by code that wrote only `due_pushed_at`: it was for the due
  // time on the row, unless that one is later than the push (a push is never
  // ahead of its due time), which is a due time set since by older code.
  db.exec("UPDATE requests SET due_pushed_for = due_at WHERE due_pushed_at IS NOT NULL AND due_pushed_for IS NULL AND due_at IS NOT NULL AND due_at <= due_pushed_at")
  // The requests check and the due-time gate read these on the daemon's main
  // thread. Without an index each read walks the table, and with cold pages
  // that stopped the daemon for seconds (#3113).
  ensureColumns(db, "requests", [["closed_at", "INTEGER"]])
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_requests_pickup ON requests(pickup_at) WHERE pickup_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_owner_check ON requests(owner_check, closed_at) WHERE owner_check IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_agent_due ON requests(agent_id, due_at) WHERE due_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_agent_closed ON requests(agent_id, state, closed_at) WHERE closed_at IS NOT NULL;
  `)
  // The one due time of a promise, who wrote it, and its history (#3340).
  ensureDueRecord(db)
  // The request state as a projection of the job state, in shadow (#3194).
  ensureRequestProjection(db)
}

/** For readers: a database without the table has no requests, and reading
 *  it must not create one. */
export function hasRequestTables(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'requests'").get()
}

function toRecord(r: any): RequestRecord {
  return {
    id: r.id, state: r.state, channel: r.channel, chatId: r.chat_id, sender: r.sender ?? null, person: r.person ?? null,
    agentId: r.agent_id, text: r.text, createdAt: r.created_at, updatedAt: r.updated_at, stateChangedAt: r.state_changed_at ?? null,
    // The due line of a request waiting on the owner (#3194 S10) is shown
    // where it always was; it no longer makes the row "needs attention".
    attentionReason: r.attention_reason ?? (r.state === "waiting_owner" ? r.due_line ?? null : null), notifiedAt: r.notified_at ?? null,
    question: r.question ?? null, closedAt: r.closed_at ?? null,
    evidence: r.evidence ?? null, closeReason: r.close_reason ?? null, closedBy: r.closed_by ?? null,
    ownerCheck: r.owner_check ?? null, ownerCheckNote: r.owner_check_note ?? null, ownerNote: r.owner_note ?? null, noteSaid: !!r.note_said,
    askedAgent: r.asked_agent ?? null,
    home: r.home_kind && r.home_link ? { kind: r.home_kind, link: r.home_link } : null,
    owedTo: r.owed_to ?? null, promise: !!r.promise, dueAt: r.due_at ?? null, dueBy: r.due_by ?? null, closeWhen: readCloseWhen(r.close_when),
    checkedAt: r.checked_at ?? null, verifiedAt: r.verified_at ?? null, verifyState: r.verify_state ?? null, verifyDetail: r.verify_detail ?? null,
    work: r.work ?? null, estimateMinutes: r.estimate_minutes ?? null,
    firstWork: r.first_work ?? null, firstEstimateMinutes: r.first_estimate_minutes ?? null,
    headline: r.headline ?? null, need: r.need ?? null, headlineBy: r.headline_by === "agent" || r.headline_by === "model" ? r.headline_by : null,
    headlineTriedAt: r.headline_tried_at ?? null,
    // A row tried before the count was kept counts as one try.
    headlineTries: r.headline_tries ?? (r.headline_tried_at == null ? 0 : 1),
    owedBy: r.owed_by ?? null, proof: readProof(r.proof), factId: r.fact_id ?? null,
    qaRequestedAt: r.qa_requested_at ?? null,
    qa: r.qa_verdict && r.qa_by && typeof r.qa_at === "number" ? { verdict: r.qa_verdict, by: r.qa_by, at: r.qa_at, note: r.qa_note ?? null } : null,
    goal: r.goal_id && r.goal_title ? { id: r.goal_id, title: r.goal_title } : null,
    resentAt: r.resent_at ?? null,
    ownerCheckAt: r.owner_check_at ?? null, sentBackAt: r.sent_back_at ?? null,
    deliverables: readDeliverables(r.deliverables), deliverableProofs: readProofs(r.deliverable_proofs),
    proofAskedAt: r.proof_asked_at ?? null, proofSignalledAt: r.proof_signalled_at ?? null,
    standing: readStanding(r.standing), ownerReopens: r.owner_reopens ?? 0,
    closeKind: (CLOSE_KINDS as readonly string[]).includes(r.close_kind) ? r.close_kind : null,
    project: r.project ?? null,
  }
}

function readDeliverables(raw: unknown): string[] | "unreadable" | null {
  if (raw === "unreadable") return "unreadable"
  if (typeof raw !== "string") return null
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null
  } catch { return null }
}

function readProofs(raw: unknown): DeliverableProof[] {
  if (typeof raw !== "string") return []
  try {
    const v = JSON.parse(raw)
    return Array.isArray(v) ? v.filter((p) => typeof p?.deliverable === "string" && typeof p?.link === "string" && typeof p?.at === "number") : []
  } catch { return [] }
}

/** A new owner note asks again (#692 B7): what was read from the old words,
 *  and the proofs given for it, no longer apply. */
const PROOF_RESET = "deliverables = NULL, deliverable_proofs = NULL, proof_asked_at = NULL, proof_signalled_at = NULL"

/** Goals shown, and requests read for them (#1168). */
export const GOALS_MAX = 50
const GOAL_REQUESTS_MAX = 2000
/** goalCounts() remembers a run's cost once it ended this long ago. */
const RUN_COST_SETTLED_MS = 60 * 60_000
const RUN_COSTS_MAX = 50_000
/** Requests listed under one goal. */
const GOAL_LIST_MAX = 50

const placeholders = (n: number) => Array(n).fill("?").join(",")

/** WHERE clause of a request waiting on QA (qa.ts awaitingQa). */
const AWAITING_QA = "qa_requested_at IS NOT NULL AND (qa_at IS NULL OR qa_at < qa_requested_at)"

/** How the quiet check words a request raised for being past its due
 *  time. Settling reads it back (#1214). */
export const OVERDUE_REASON = "Past its due time"

/** How the tracker words a request raised for a hand-off that failed,
 *  timed out or was lost. Settling reads it back once its retry came
 *  back done (#1520). */
export const HANDOFF_REASON = "The work handed to "

/** A request whose handed-on work all came back done (#1138). A hand-off
 *  that failed, timed out or was lost counts for nothing once one handed
 *  to the same agent after it ended came back done: that was its retry
 *  (#1522). Two running side by side are not each other's retry, lost or
 *  not: they may be two different parts (#1520). One still out, waiting,
 *  from before endings were kept, or to another agent holds it. */
const CAME_BACK = `r.close_when IS NULL AND COALESCE(r.promise, 0) = 0 AND r.pickup_at IS NULL
  AND EXISTS (SELECT 1 FROM request_links l WHERE l.request_id = r.id AND l.kind = 'delegation' AND l.ended = 'done')
  AND NOT EXISTS (SELECT 1 FROM request_links l WHERE l.request_id = r.id AND l.kind = 'delegation'
                  AND (l.ended IS NULL OR l.ended NOT IN ('done', 'superseded'))
                  AND NOT (l.ended IN ('error', 'lost', 'timeout') AND l.agent IS NOT NULL AND EXISTS (
                    SELECT 1 FROM request_links d WHERE d.request_id = r.id AND d.kind = 'delegation' AND d.ended = 'done'
                      AND d.agent = l.agent AND d.at > l.ended_at)))
  AND NOT EXISTS (SELECT 1 FROM request_links l WHERE l.request_id = r.id AND l.kind = 'workflow')`

/** Needs attention for a reason settling clears once the handed work came
 *  back: past its due time (#1214), or a hand-off that did not end done
 *  (#1520). */
const settleableAttention = (col: string) => `(${col} LIKE '${OVERDUE_REASON}%' OR ${col} LIKE '${HANDOFF_REASON}%')`

/** SET clause for a statement that writes `state`: the change time moves
 *  only when the state is really different. Takes the new state, then now. */
const STATE_CHANGED = "state_changed_at = CASE WHEN state IS ? THEN state_changed_at ELSE ? END"
/** The owner's ask about a close as superseded (#2082) is over once the
 *  request moves on: their reply, their chat, a new question. */
const ASK_ENDS = `owner_check = CASE WHEN owner_check = '${OWNER_ASKED}' THEN '${OWNER_ANSWERED}' ELSE owner_check END`

// --- Each request move writes its job state in the same UPDATE (#3194 v2.2) ---
// `state` is read from the job state (src/jobs/request-label.ts); until it
// is read-only, every writer here keeps the two in step, and the drift
// trigger (projection.ts) counts any write that does not.
/** In progress: a run's working or continue stays, anything else is working. */
/** The owner picked it up or handed it on: the note of a block or a stall
 *  a run's job state put on it goes with the hold (it was liftJobHold,
 *  which set the job state to NULL; a request row never has none now). */
const LIFT_HOLD_NOTE = "job_note = CASE WHEN job_state IN ('blocked', 'stalled') THEN NULL ELSE job_note END"
/** The daemon's own resend (#1542) is not the owner's word: a block or a
 *  stall a run declared stands (the drift table counts that row until
 *  PR 1c writes the label from the job store's moves). */
const RESEND_KEEPS_HOLD = `job_state = CASE
  WHEN declared_at IS NOT NULL AND job_state IN ('blocked', 'stalled') THEN job_state
  WHEN job_state IN ('working', 'continue') THEN job_state
  ELSE 'working' END`
const JOB_IN_PROGRESS = `job_state = CASE WHEN job_state IN ('working', 'continue') THEN job_state ELSE 'working' END,
  waiting_on = NULL, stalled_at = NULL, requester_told_at = NULL`
/** Waiting on the owner. A wake set for the work is spent: the owner's
 *  answer moves it on, and the request's own due checks hold it. */
const JOB_WAITING_OWNER = "job_state = 'waiting', waiting_on = 'owner', wake_at = NULL, stalled_at = NULL, due_line = NULL"
/** Waiting on someone else: who it is stays as the run named it. */
const JOB_WAITING_OTHER = "job_state = 'waiting', waiting_on = CASE WHEN waiting_on = 'owner' THEN NULL ELSE waiting_on END, stalled_at = NULL"
/** Needs attention: a flag. A state a run declared stays, and so does a
 *  wake armed for the work (`continue`, armDueWake: an overdue promise
 *  still wakes its agent). A request move's own `working` stands for the
 *  NULL that JOB_STATE_SQL read as blocked before (#3194): it becomes
 *  blocked, so the job readers see no change. */
const JOB_ATTENTION = `job_state = CASE
  WHEN declared_at IS NOT NULL AND job_state IN ('working', 'continue', 'waiting', 'blocked', 'stalled') THEN job_state
  WHEN job_state IN ('continue', 'waiting', 'blocked', 'stalled') THEN job_state
  ELSE 'blocked' END`
/** Closed. `declined` tells a decline from a drop (both are dropped). */
const jobClosed = (state: ClosedState) =>
  `job_state = '${state === "done" ? "done" : "dropped"}', declined = ${state === "declined" ? 1 : 0}, wake_at = NULL, due_line = NULL`

/** A run of checks that just finished. `number`: the merge request it ran
 *  for, when it may have run on another commit than the one pushed. */
export interface ChecksArrived { provider: "github" | "gitlab"; project: string; commit: string; number?: number }

export class RequestStore {
  /** Seen once: the job store's columns are on the table (`armDueWake`). */
  private jobColumns = false

  constructor(private db: Database.Database) {
    ensureRequestTables(db)
    db.pragma("foreign_keys = ON")
  }

  /** Note a turn a person started. Linked to its run. */
  addCandidate(input: {
    id: string; runId: string; channel: string; chatId: string; sender?: string | null
    person?: string | null; agentId: string; text: string; now: number
    /** Who started the chain (#3341): the turn's own record. */
    origin?: RootInitiator | null
  }): void {
    // Owed to whoever asked: the known person, else the sender (#1039).
    const owedTo = input.person ?? input.sender ?? null
    this.db.prepare(
      `INSERT OR IGNORE INTO requests (id, state, kind, channel, chat_id, sender, person, agent_id, text, created_at, updated_at, state_changed_at, owed_to, project)
       VALUES (?, 'candidate', 'candidate', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(input.id, input.channel, input.chatId, input.sender ?? null, input.person ?? null, input.agentId, input.text.slice(0, TEXT_MAX), input.now, input.now, input.now, owedTo, projectOf(input))
    writeOrigin(this.db, input.id, input)
    this.link(input.id, "run", input.runId, input.now)
    labelWork(this.db, input.id, input.now)
  }

  /** An agent's promise (#1039): open at once, in progress, owed to
   *  `owedTo`. The chat is the one of the turn that made it. */
  addPromise(input: {
    id: string; channel: string; chatId: string; agentId: string; text: string; owedTo: string
    owedBy?: string | null; dueAt?: number | null; /** Who wrote `dueAt`. */ dueBy?: string | null; closeWhen?: CloseWhen | null; home?: RequestHome | null
    /** The job or request of the turn that made it (#3331). */
    parentId?: string | null; now: number
    /** Who started the chain (#3341); unset: its parent's. */
    origin?: RootInitiator | null
  }): void {
    this.db.prepare(
      `INSERT INTO requests (id, state, kind, job_state, channel, chat_id, agent_id, text, created_at, updated_at, state_changed_at, owed_to, owed_by, promise, due_at, close_when, home_kind, home_link, project)
       VALUES (?, 'in_progress', 'request', 'working', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    ).run(
      input.id, input.channel, input.chatId, input.agentId, input.text.slice(0, TEXT_MAX), input.now, input.now, input.now, input.owedTo,
      input.owedBy ?? null, null, input.closeWhen ? JSON.stringify(input.closeWhen) : null,
      input.home?.kind ?? null, input.home ? input.home.link.slice(0, HOME_LINK_MAX) : null,
      // A home address names the project as well as the words do.
      projectOf({ channel: input.channel, chatId: input.chatId, text: input.home ? `${input.text}\n${input.home.link}` : input.text }),
    )
    if (input.dueAt != null) this.setDue(input.id, input.dueAt, input.dueBy ?? null, input.now)
    // The column belongs to the job ledger's migration: written only when asked.
    if (input.parentId) this.db.prepare("UPDATE requests SET parent_id = ? WHERE id = ?").run(input.parentId, input.id)
    writeOrigin(this.db, input.id, input)
    if (input.home) this.linkHome(input.id, input.home, input.now)
    labelWork(this.db, input.id, input.now)
  }

  /** A post the owner wrote on the Wall (#1355): open at once, in
   *  progress, owed to the owner, and marked for pick-up, so the daemon's
   *  requests check gives it to the agent as a new turn. */
  addWallPost(input: { id: string; agentId: string; text: string; now: number }): void {
    this.db.prepare(
      `INSERT INTO requests (id, state, kind, job_state, channel, chat_id, sender, agent_id, text, created_at, updated_at, state_changed_at, owed_to, pickup_at, project)
       VALUES (?, 'in_progress', 'request', 'working', ?, 'owner', 'owner', ?, ?, ?, ?, ?, 'owner', ?, ?)`,
    ).run(input.id, WALL_CHANNEL, input.agentId, input.text.slice(0, TEXT_MAX), input.now, input.now, input.now, input.now,
      projectOf({ channel: WALL_CHANNEL, chatId: "owner", text: input.text }))
    writeOrigin(this.db, input.id, { origin: withOriginId({ kind: "human", channel: WALL_CHANNEL, sender: "owner", agentId: input.agentId, owner: true }) })
    labelWork(this.db, input.id, input.now)
  }

  /** Whether an item of any kind has this id: `get` leaves jobs out. */
  has(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM requests WHERE id = ?").get(id)
  }

  /** The item a run belongs to, whatever its state or kind. */
  itemOfRun(runId: string): string | null {
    const row = this.db.prepare("SELECT request_id AS id FROM request_links WHERE kind = 'run' AND ref = ? ORDER BY rowid DESC LIMIT 1").get(runId) as { id: string } | undefined
    return row?.id ?? null
  }

  /** Who started the chain of this item (#3341), or null: not recorded. */
  originOf(id: string): RootInitiator | null {
    return readOrigin(this.db, id)
  }

  /** The newest open promise of this agent, owed to `owedTo`, with the
   *  same words, trimmed and in any case (#2078, #2079). A promise call
   *  that times out on the agent's side still lands in the daemon, and the
   *  agent's retry must find it instead of opening a second one; so must
   *  the same promise made again later while the first is still open. */
  findOpenPromise(agentId: string, owedTo: string, text: string): string | null {
    const words = (t: string) => t.slice(0, TEXT_MAX).trim().toLowerCase()
    const want = words(text)
    const rows = this.db.prepare(
      `SELECT id, text FROM requests WHERE agent_id = ? AND promise = 1 AND owed_to = ?
         AND state IN (${placeholders(OPEN_STATES.length)}) ORDER BY created_at DESC, rowid DESC`,
    ).all(agentId, owedTo, ...OPEN_STATES) as Array<{ id: string; text: string }>
    return rows.find((r) => words(r.text) === want)?.id ?? null
  }

  /** New words for an open request's loop (#2079): a follow-up run says
   *  what it now promises on the loop it follows. */
  setText(id: string, text: string, now: number): void {
    this.db.prepare("UPDATE requests SET text = ?, updated_at = ? WHERE id = ?").run(text.slice(0, TEXT_MAX), now, id)
  }

  /** How many open promises this agent holds. */
  openPromises(agentId: string): number {
    return (this.db.prepare(
      `SELECT COUNT(*) AS n FROM requests WHERE agent_id = ? AND promise = 1 AND state IN (${placeholders(OPEN_STATES.length)})`,
    ).get(agentId, ...OPEN_STATES) as { n: number }).n
  }

  /** The earliest-due open promise in this chat (any agent), for a talk's
   *  importance (#1892 phase 5). `dueAt` null: open promises, none with a
   *  due time. Null: no open promise. */
  openPromiseInChat(channel: string, chatId: string): { dueAt: number | null } | null {
    const r = this.db.prepare(
      `SELECT COUNT(*) AS n, MIN(due_at) AS due FROM requests WHERE channel = ? AND chat_id = ? AND promise = 1 AND state IN (${placeholders(OPEN_STATES.length)})`,
    ).get(channel, chatId, ...OPEN_STATES) as { n: number; due: number | null }
    return r.n > 0 ? { dueAt: r.due ?? null } : null
  }

  /** Did this agent open a promise in this chat since `since`? */
  promisedInChat(agentId: string, channel: string, chatId: string, since: number): boolean {
    return !!this.db.prepare(
      "SELECT 1 FROM requests WHERE agent_id = ? AND channel = ? AND chat_id = ? AND promise = 1 AND created_at >= ? LIMIT 1",
    ).get(agentId, channel, chatId, since)
  }

  /** Did this agent record something with a time behind it since `since`
   *  (the start of a run, #1908)? An open request, promise or job of its
   *  own whose due time is still ahead of `since`, made or changed since;
   *  a job of its own with a wake armed since; a plan step of its own told
   *  to wait until a time since. */
  dueRecordedSince(agentId: string, since: number): boolean {
    if (this.db.prepare(
      `SELECT 1 FROM requests WHERE agent_id = ? AND state NOT IN (${placeholders(CLOSED_STATES.length)}) AND due_at IS NOT NULL AND due_at > ?
         AND (created_at >= ? OR updated_at >= ?) LIMIT 1`,
    ).get(agentId, ...CLOSED_STATES, since, since, since)) return true
    if (this.hasJobColumns() && this.db.prepare(
      `SELECT 1 FROM requests WHERE agent_id = ? AND wake_at IS NOT NULL AND wake_at > ? AND updated_at >= ?
         AND state NOT IN (${placeholders(CLOSED_STATES.length)}) LIMIT 1`,
    ).get(agentId, since, since, ...CLOSED_STATES)) return true
    const steps = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'request_plan_steps'").get()
      && (this.db.prepare("PRAGMA table_info(request_plan_steps)").all() as Array<{ name: string }>).some((c) => c.name === "wait_until")
    return !!steps && !!this.db.prepare(
      "SELECT 1 FROM request_plan_steps WHERE agent_id = ? AND wait_until IS NOT NULL AND wait_until > ? AND updated_at >= ? LIMIT 1",
    ).get(agentId, since, since)
  }

  /** Promises an agent owes that are past their due time, still open and
   *  at work, and not pushed for that due time yet (#1908): the requests
   *  check wakes the agent and tells whoever waits, once (`markDuePushed`). */
  duePromises(now: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE promise = 1 AND COALESCE(owed_by, '') != ? AND state IN ('in_progress', 'waiting_other')
         AND due_at IS NOT NULL AND due_at <= ? AND (due_pushed_for IS NULL OR due_pushed_for != due_at) ORDER BY due_at, rowid`,
    ).all(OWED_TO_OWNER, now).map(toRecord)
  }

  /** The promise was pushed for the due time it has now. The mark holds
   *  that due time (#1912): a different one, whichever version set it, is
   *  not pushed yet. */
  markDuePushed(id: string, now: number, woken: boolean | null = null): void {
    this.db.prepare("UPDATE requests SET due_pushed_at = ?, due_pushed_for = due_at, due_push_woken = ? WHERE id = ?").run(now, woken === null ? null : woken ? 1 : 0, id)
  }

  /** Open promises an agent owes, pushed for the due time they have now
   *  between `since` and `before`, whose missed-PR follow-up has not run
   *  for that due time (#2279). Each is read once: `markPrLead`. */
  prLeadsDue(since: number, before: number): Array<RequestRecord & { duePushedAt: number; dueWoken: boolean }> {
    return (this.db.prepare(
      `SELECT * FROM requests WHERE promise = 1 AND COALESCE(owed_by, '') != ? AND state IN (${placeholders(OPEN_STATES.length)})
         AND due_at IS NOT NULL AND due_pushed_for = due_at AND due_pushed_at >= ? AND due_pushed_at <= ?
         AND (pr_lead_for IS NULL OR pr_lead_for != due_at) ORDER BY due_pushed_at, rowid`,
    ).all(OWED_TO_OWNER, ...OPEN_STATES, since, before) as any[]).map((row) => ({ ...toRecord(row), duePushedAt: row.due_pushed_at, dueWoken: row.due_push_woken !== 0 }))
  }

  /** The missed-PR follow-up ran for the due time it has now (#2279). */
  markPrLead(id: string): void {
    this.db.prepare("UPDATE requests SET pr_lead_for = due_at WHERE id = ?").run(id)
  }

  /** Open promises an agent owes, due within `leadMs` of `now` and not
   *  yet due, whose agent was not woken ahead of that due time
   *  (retro:01M7ZMDDWBC76VKP5NXF9CE9ZY). Each is read once: `markLeadWoken`. */
  leadPromises(now: number, leadMs: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE promise = 1 AND COALESCE(owed_by, '') != ? AND state IN ('in_progress', 'waiting_other')
         AND due_at IS NOT NULL AND due_at > ? AND due_at <= ? AND (lead_woken_for IS NULL OR lead_woken_for != due_at) ORDER BY due_at, rowid`,
    ).all(OWED_TO_OWNER, now, now + leadMs).map(toRecord)
  }

  markLeadWoken(id: string): void {
    this.db.prepare("UPDATE requests SET lead_woken_for = due_at WHERE id = ?").run(id)
  }

  /** Open promises an agent owes, pushed for the due time they have now,
   *  that fell due at or before `before` and were not raised for it after
   *  their grace (retro:01M7ZMDDWBC76VKP5NXF9CE9ZY): `markGraceRaised`. */
  graceDue(before: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE promise = 1 AND COALESCE(owed_by, '') != ? AND state IN ('in_progress', 'waiting_other')
         AND due_at IS NOT NULL AND due_at <= ? AND due_pushed_for = due_at
         AND (grace_raised_for IS NULL OR grace_raised_for != due_at) ORDER BY due_at, rowid`,
    ).all(OWED_TO_OWNER, before).map(toRecord)
  }

  markGraceRaised(id: string): void {
    this.db.prepare("UPDATE requests SET grace_raised_for = due_at WHERE id = ?").run(id)
  }

  /** Open items with no due time, made before `before`, whose agent was
   *  not asked for one yet, oldest first. Not one waiting on
   *  the owner, and not a standing order: neither is the agent's to date. */
  noDueUnasked(before: number, limit: number): RequestRecord[] {
    // One that waits for a slot under its agent's cap has none on purpose (#3342).
    const capped = (this.db.prepare("PRAGMA table_info(due_slots)").all() as Array<{ name: string }>).some((c) => c.name === "capped_at")
      ? "AND id NOT IN (SELECT request_id FROM due_slots WHERE capped_at IS NOT NULL)" : ""
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(OPEN_STATES.length)}) AND due_at IS NULL AND due_asked_at IS NULL
         AND state != 'waiting_owner' AND ${NOT_STANDING} ${capped}
         AND created_at < ? ORDER BY created_at, rowid LIMIT ?`,
    ).all(...OPEN_STATES, before, limit).map(toRecord)
  }

  /** Its agent was asked for a due time. */
  markDueAsked(id: string, now: number): void {
    this.db.prepare("UPDATE requests SET due_asked_at = ? WHERE id = ?").run(now, id)
  }

  /** It was already pushed for the due time it has now. */
  duePushedNow(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM requests WHERE id = ? AND due_at IS NOT NULL AND due_pushed_for = due_at").get(id)
  }

  /** Seen once: the job store's columns are on the table. */
  private hasJobColumns(): boolean {
    if (!this.jobColumns) {
      const cols = this.db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>
      this.jobColumns = cols.some((c) => c.name === "wake_at") && cols.some((c) => c.name === "job_state")
    }
    return this.jobColumns
  }

  /** A promise's due time wakes the agent that owes it: the
   *  job wake (`dueWakes`) starts its run at `at`. Only a loop with no
   *  wake set, and no job state or "working" (a spent wake, #1861): any
   *  other declared state, or a wake already armed, stands. True when
   *  the wake is armed. */
  armDueWake(id: string, at: number, note: string, now: number): boolean {
    // The job columns come with the job store; without it there is no wake.
    if (!this.hasJobColumns()) return false
    return this.move(id, "request:armDueWake",
      // A wait on someone else no run declared keeps waiting: the due
      // time is its check time (#3194 PR 1c, v2.1 §3 "waiting_other:
      // check_at"), so it still reads waiting_other and logs no drift.
      // dueWakes takes a waiting row's wake as it takes a continue's.
      `UPDATE requests SET job_state = CASE WHEN state = 'waiting_other' THEN 'waiting' ELSE 'continue' END, wake_at = ?, job_note = ?, updated_at = ?
       WHERE id = ? AND kind = 'request' AND ((state = 'in_progress' AND COALESCE(job_state, 'working') = 'working')
         OR (state = 'waiting_other' AND COALESCE(job_state, 'waiting') IN ('working', 'waiting') AND declared_at IS NULL)) AND wake_at IS NULL`,
      [at, note.slice(0, 1000), now, id])
  }

  /** A changed due time moves its wake (#2081): the wake the old due
   *  time armed, or any wake later than the new one, comes to `at`. An
   *  earlier wake stands. True when the wake moved. */
  moveDueWake(id: string, at: number, oldDue: number | null, note: string, now: number): boolean {
    if (!this.hasJobColumns()) return false
    return this.db.prepare(
      `UPDATE requests SET wake_at = ?, job_note = ?, updated_at = ?
       WHERE id = ? AND ((state = 'in_progress' AND job_state = 'continue') OR (state = 'waiting_other' AND job_state IN ('continue', 'waiting')))
         AND wake_at IS NOT NULL AND (wake_at = ? OR wake_at > ?)`,
    ).run(at, note.slice(0, 1000), now, id, oldDue ?? -1, at).changes > 0
  }

  /** A wake is armed on it at or before `at`. */
  hasWakeBefore(id: string, at: number): boolean {
    if (!this.hasJobColumns()) return false
    return !!this.db.prepare("SELECT 1 FROM requests WHERE id = ? AND wake_at IS NOT NULL AND wake_at <= ?").get(id, at)
  }

  /** Write the one due time of a request (#3340), with who wrote it. The
   *  doer's time replaces any other. Anyone else's is a guess: false when
   *  the doer's own time stands and this one is kept only as history. */
  setDue(id: string, dueAt: number | null, by: string | null, now: number): boolean {
    return writeDue(this.db, id, dueAt, by, now)
  }

  /** Every due time written for it, oldest first: history, never the
   *  current one (`RequestRecord.dueAt`). */
  dueHistory(id: string): DueTime[] {
    return dueHistory(this.db, id)
  }

  /** How the open promises are dated, and how often a time changed. */
  dueCounts(since: number, now: number): DueCounts {
    return dueCounts(this.db, since, now)
  }

  /** Give an open request a checker, from accept or wait. */
  setLoop(id: string, loop: { closeWhen?: CloseWhen | null }, now: number): void {
    if (loop.closeWhen !== undefined) {
      this.db.prepare("UPDATE requests SET close_when = ?, verify_state = NULL, verify_detail = NULL, updated_at = ? WHERE id = ?")
        .run(loop.closeWhen ? JSON.stringify(loop.closeWhen) : null, now, id)
    }
  }

  /** What the agent declared about the work on accept (#1048). Only the
   *  fields given are written; the first value of each is kept too.
   *  Not a touch: a refused accept is not progress. */
  setWork(id: string, w: { work?: string; estimateMinutes?: number }): void {
    if (w.work !== undefined) {
      this.db.prepare("UPDATE requests SET work = ?, first_work = COALESCE(first_work, ?) WHERE id = ?").run(w.work, w.work, id)
    }
    if (w.estimateMinutes !== undefined) {
      this.db.prepare("UPDATE requests SET estimate_minutes = ?, first_estimate_minutes = COALESCE(first_estimate_minutes, ?) WHERE id = ?")
        .run(w.estimateMinutes, w.estimateMinutes, id)
    }
    // What the doer says it is changes its kind and its size (#3342).
    if (w.work !== undefined || w.estimateMinutes !== undefined) labelWork(this.db, id, Date.now())
  }

  /** What the request is, in the owner's terms (#1126). The agent's words
   *  always win; the model's only fill a request that has none, so a late
   *  model answer never replaces what the agent said meanwhile. A field
   *  left undefined is kept. Not a touch: describing is not progress. */
  setHeadline(id: string, h: { headline?: string; need?: string }, by: "agent" | "model"): boolean {
    if (h.headline === undefined && h.need === undefined) return false
    const guard = by === "model" ? " AND headline IS NULL" : ""
    // headline_by says who wrote the headline: a need alone does not change it.
    return this.db.prepare(
      `UPDATE requests SET headline = COALESCE(?, headline), need = COALESCE(?, need),
         headline_by = CASE WHEN ? IS NULL THEN headline_by ELSE ? END WHERE id = ?${guard}`,
    ).run(h.headline ?? null, h.need ?? null, h.headline ?? null, by, id).changes > 0
  }

  /** Open requests the owner may see that have no headline yet and were
   *  not tried, newest first: the ones the daemon writes one for. With
   *  `retry`, also those tried fewer than `maxTries` times, the last
   *  time at or before `before` (#3017). */
  withoutHeadline(limit = 20, jobsSince?: number, retry?: { before: number; maxTries: number }): RequestRecord[] {
    // Open jobs from other doors too (#2555), when asked: only the recent
    // ones, so a backlog never turns into a long run of model calls.
    const jobs = jobsSince === undefined ? ""
      : ` OR (kind = 'job' AND job_state IN ('working', 'continue', 'waiting', 'blocked', 'stalled') AND created_at >= ?)`
    const tried = retry
      ? `(headline_tried_at IS NULL OR (headline_tried_at <= ? AND COALESCE(headline_tries, 1) < ?))`
      : "headline_tried_at IS NULL"
    return this.db.prepare(
      `SELECT * FROM requests WHERE (state IN (${placeholders(OPEN_STATES.length)})${jobs}) AND headline IS NULL AND ${tried}
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).all(...OPEN_STATES, ...(jobsSince === undefined ? [] : [jobsSince]), ...(retry ? [retry.before, retry.maxTries] : []), limit).map(toRecord)
  }

  /** Claim the next model call for this request's headline. `seen` is
   *  the last try the caller read: true for the caller that got it, false
   *  when another caller claimed it since, so two passes working from
   *  older copies never both pay for it. */
  markHeadlineTried(id: string, now: number, seen: number | null = null): boolean {
    return this.db.prepare(
      `UPDATE requests SET headline_tried_at = ?,
         headline_tries = COALESCE(headline_tries, CASE WHEN headline_tried_at IS NULL THEN 0 ELSE 1 END) + 1
       WHERE id = ? AND headline_tried_at IS ?`,
    ).run(now, id, seen).changes > 0
  }

  /** The goal the request serves (#1168), from accept. A later accept
   *  with another goal moves it. Not a touch: naming a goal is not progress. */
  setGoal(id: string, goal: RequestGoal): void {
    this.db.prepare("UPDATE requests SET goal_id = ?, goal_title = ? WHERE id = ?").run(goal.id, goal.title, id)
  }

  /** Moves a request to a project, or to "No project" with null (#2587).
   *  Open or closed alike; not a touch. False: no such request. */
  setProject(id: string, project: string | null): boolean {
    return this.db.prepare("UPDATE requests SET project = ? WHERE id = ? AND kind = 'request'").run(project, id).changes > 0
  }

  /** How many requests in these states each project has (#2587), most
   *  first; null is "No project". */
  projectCounts(states: readonly RequestState[]): Array<{ project: string | null; count: number }> {
    return (this.db.prepare(
      `SELECT project, COUNT(*) AS n FROM requests WHERE state IN (${placeholders(states.length)}) GROUP BY project ORDER BY n DESC, project ASC`,
    ).all(...states) as Array<{ project: string | null; n: number }>).map((r) => ({ project: r.project ?? null, count: r.n }))
  }

  /** Every goal a request names (#1168), most recently active first: its
   *  requests open and closed alike (closed ones until they age out), and
   *  the cost of the runs linked to them. Cost needs the task traces; a
   *  database without them sums nothing. */
  goals(limit = GOALS_MAX): GoalSummary[] {
    const rows = this.db.prepare(
      `SELECT * FROM requests WHERE goal_id IS NOT NULL AND state != 'candidate' ORDER BY updated_at DESC, rowid DESC LIMIT ?`,
    ).all(GOAL_REQUESTS_MAX).map(toRecord)
    const cost = new Map<string, { usd: number | null; runs: number; unpriced: number }>()
    try {
      const priced = this.db.prepare(
        `SELECT l.request_id AS id, SUM(t.cost_usd) AS usd, COUNT(*) AS runs, SUM(CASE WHEN t.cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced
         FROM request_links l JOIN requests r ON r.id = l.request_id JOIN task_traces t ON t.task_id = l.ref
         WHERE l.kind IN ('run', 'step_run') AND r.goal_id IS NOT NULL GROUP BY l.request_id`,
      ).all() as Array<{ id: string; usd: number | null; runs: number; unpriced: number }>
      for (const p of priced) cost.set(p.id, p)
    } catch {
      // No task traces in this database: no cost to show.
    }
    const byGoal = new Map<string, GoalSummary>()
    for (const r of rows) {
      const goal = r.goal!
      let g = byGoal.get(goal.id)
      // Rows come newest first: the first one names the goal.
      if (!g) byGoal.set(goal.id, g = { id: goal.id, title: goal.title, open: 0, done: 0, dropped: 0, progress: null, costUsd: 0, runs: 0, unpriced: 0, lastAt: r.updatedAt, requests: [] })
      if (r.state === "done") g.done++
      else if ((CLOSED_STATES as readonly string[]).includes(r.state)) g.dropped++
      else g.open++
      const c = cost.get(r.id)
      if (c) {
        g.costUsd += c.usd ?? 0
        g.runs += c.runs
        g.unpriced += c.unpriced
      }
      const words = (r.headline ?? r.text).replace(/\s+/g, " ").trim()
      // The counts and the cost take every request; the list, the newest.
      if (g.requests.length >= GOAL_LIST_MAX) continue
      const item: GoalRequest = {
        id: r.id, state: r.state, agentId: r.agentId, title: words.length > 120 ? `${words.slice(0, 119)}…` : words,
        createdAt: r.createdAt, closedAt: r.closedAt, costUsd: c?.usd ?? null,
      }
      g.requests.push(item)
    }
    const out = [...byGoal.values()].slice(0, limit)
    for (const g of out) {
      g.progress = g.open + g.done ? g.done / (g.open + g.done) : null
      g.costUsd = Math.round(g.costUsd * 10_000) / 10_000
    }
    return out
  }

  /** Costs of runs that ended a while ago, by run id (#3855). A priced run
   *  does not change, and looking up thousands of them on every Wall build
   *  took seconds. */
  private endedRunCosts = new Map<string, number>()
  /** Start of the oldest trace when endedRunCosts was last used. */
  private oldestTraceAt: number | null = null

  /** The cost of each run that has a trace; null: it has no price yet. */
  private runCosts(ids: string[]): Map<string, number | null> {
    const out = new Map<string, number | null>()
    // The daemon, another process, deletes the oldest traces when it starts:
    // a deleted run no longer counts, so its remembered cost must go too.
    const oldest = (this.db.prepare("SELECT MIN(started_at) AS at FROM task_traces").get() as { at: number | null }).at
    if (oldest !== this.oldestTraceAt) {
      this.endedRunCosts.clear()
      this.oldestTraceAt = oldest
    }
    const ask = new Set<string>()
    for (const id of ids) {
      const known = this.endedRunCosts.get(id)
      if (known !== undefined) out.set(id, known)
      else ask.add(id)
    }
    if (this.endedRunCosts.size > RUN_COSTS_MAX) this.endedRunCosts.clear()
    const before = Date.now() - RUN_COST_SETTLED_MS
    const list = [...ask]
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500)
      const rows = this.db.prepare(
        `SELECT task_id AS id, cost_usd AS usd, finished_at AS endedAt FROM task_traces WHERE task_id IN (${placeholders(part.length)})`,
      ).all(...part) as Array<{ id: string; usd: number | null; endedAt: number | null }>
      for (const r of rows) {
        out.set(r.id, r.usd)
        if (r.usd !== null && r.endedAt !== null && r.endedAt < before) this.endedRunCosts.set(r.id, r.usd)
      }
    }
    return out
  }

  /** goals() without each goal's request list, counted in SQL (#1396): the
   *  Wall reads it on every load. It reads the same requests goals() does,
   *  and prices only their runs, so both give the same numbers. */
  goalCounts(limit = GOALS_MAX): Array<Omit<GoalSummary, "requests">> {
    const kept = `WITH kept AS (
        SELECT id, goal_id, goal_title, state, updated_at, rowid AS rid FROM requests
        WHERE goal_id IS NOT NULL AND goal_title IS NOT NULL AND state != 'candidate' ORDER BY updated_at DESC, rowid DESC LIMIT ?)`
    const rows = this.db.prepare(
      `${kept}, ranked AS (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY goal_id ORDER BY updated_at DESC, rid DESC) AS n FROM kept)
       SELECT k.goal_id AS id, f.goal_title AS title, f.updated_at AS lastAt,
         SUM(CASE WHEN k.state = 'done' THEN 1 ELSE 0 END) AS done,
         SUM(CASE WHEN k.state IN (${placeholders(CLOSED_STATES.length)}) AND k.state != 'done' THEN 1 ELSE 0 END) AS dropped,
         SUM(CASE WHEN k.state NOT IN (${placeholders(CLOSED_STATES.length)}) THEN 1 ELSE 0 END) AS open
       FROM kept k JOIN ranked f ON f.goal_id = k.goal_id AND f.n = 1
       GROUP BY k.goal_id ORDER BY f.updated_at DESC, f.rid DESC LIMIT ?`,
    ).all(GOAL_REQUESTS_MAX, ...CLOSED_STATES, ...CLOSED_STATES, limit) as Array<{ id: string; title: string; lastAt: number; open: number; done: number; dropped: number }>
    if (!rows.length) return []
    const cost = new Map<string, { usd: number | null; runs: number; unpriced: number }>()
    try {
      const links = this.db.prepare(
        `${kept}
         SELECT k.goal_id AS id, l.ref AS run FROM kept k JOIN request_links l ON l.request_id = k.id
         WHERE l.kind IN ('run', 'step_run')`,
      ).all(GOAL_REQUESTS_MAX) as Array<{ id: string; run: string }>
      const costs = this.runCosts(links.map((l) => l.run))
      for (const { id, run } of links) {
        const usd = costs.get(run)
        if (usd === undefined) continue
        const c = cost.get(id) ?? { usd: 0, runs: 0, unpriced: 0 }
        c.usd = (c.usd ?? 0) + (usd ?? 0)
        c.runs++
        if (usd === null) c.unpriced++
        cost.set(id, c)
      }
    } catch {
      // No task traces in this database: no cost to show.
    }
    return rows.map((r) => {
      const c = cost.get(r.id)
      return {
        id: r.id, title: r.title, open: r.open, done: r.done, dropped: r.dropped,
        progress: r.open + r.done ? r.done / (r.open + r.done) : null,
        costUsd: Math.round((c?.usd ?? 0) * 10_000) / 10_000, runs: c?.runs ?? 0, unpriced: c?.unpriced ?? 0, lastAt: r.lastAt,
      }
    })
  }

  /** What the checker said. `met` is written by closeVerified, not here.
   *  Not a touch: a check is not activity on the loop. */
  markChecked(id: string, state: VerifyState | null, detail: string, now: number): void {
    this.db.prepare("UPDATE requests SET checked_at = ?, verify_state = ?, verify_detail = ? WHERE id = ?")
      .run(now, state, detail.slice(0, REASON_MAX) || null, id)
  }

  /** A request closed done without anyone saying what kind of work it was
   *  (the owner, a check or a hand-back closed it before the agent did) is
   *  recorded as a reply, so every request has a kind (the owner 2026-11-25). */
  private typeIfMissing(id: string): void {
    this.db.prepare("UPDATE requests SET work = 'reply' WHERE id = ? AND (work IS NULL OR work = '')").run(id)
  }

  /** The checker found the evidence: closed as done, with its words. Its
   *  proof is the check that ran (#1138 D). */
  closeVerified(id: string, evidence: string, now: number): boolean {
    const text = evidence.trim().slice(0, CHECK_EVIDENCE_MAX) || "the check was met"
    const proof: Proof = { kind: "check", value: text, ranAt: now }
    const closed = this.move(id, "request:closeVerified",
      `UPDATE requests SET state = 'done', ${jobClosed("done")}, closed_at = ?, updated_at = ?, state_changed_at = ?, evidence = ?, close_reason = NULL,
         checked_at = ?, verified_at = ?, verify_state = 'verified', verify_detail = ?, proof = ?,
         closed_by = 'check', owner_check = 'pending', owner_check_at = NULL, owner_check_note = NULL
       WHERE id = ? AND kind != 'job' AND state NOT IN (${placeholders(CLOSED_STATES.length)}) AND ${NOT_STANDING}`,
      [now, now, now, text, now, now, text, JSON.stringify(proof), id, ...CLOSED_STATES])
    if (closed) {
      this.typeIfMissing(id)
      this.done(id)
      this.closedDone(id)
    }
    return closed
  }

  private doneHooks = new Set<(r: RequestRecord) => void>()

  /** Called after every close as done, with the closed request (#1138 D).
   *  Returns the function that removes it. */
  onDone(fn: (r: RequestRecord) => void): () => void {
    this.doneHooks.add(fn)
    return () => { this.doneHooks.delete(fn) }
  }

  private done(id: string): void {
    if (!this.doneHooks.size) return
    const r = this.get(id)
    if (r) for (const fn of this.doneHooks) fn(r)
  }

  private settledHooks = new Set<(r: RequestRecord) => void>()

  /** Called after the settle pass closes a request (unverified, #2265).
   *  Kept apart from `onDone`, whose hooks (a promise's fact) want a
   *  verified close. Returns the function that removes it. */
  onSettled(fn: (r: RequestRecord) => void): () => void {
    this.settledHooks.add(fn)
    return () => { this.settledHooks.delete(fn) }
  }

  private settledDone(id: string): void {
    if (!this.settledHooks.size) return
    const r = this.get(id)
    if (r) for (const fn of this.settledHooks) fn(r)
  }

  private closedHooks = new Set<(r: RequestRecord) => void>()

  /** Called after every close: done, declined or dropped, by any path
   *  (close, closeVerified, settle). The precedent cards (#2619) hook
   *  here. Returns the function that removes it. */
  onClosed(fn: (r: RequestRecord) => void): () => void {
    this.closedHooks.add(fn)
    return () => { this.closedHooks.delete(fn) }
  }

  private closedDone(id: string): void {
    if (!this.closedHooks.size) return
    const r = this.get(id)
    if (r) for (const fn of this.closedHooks) {
      // A hook never undoes the close; its failure is logged, not hidden.
      try { fn(r) } catch (e: any) { logger.warn(`[requests] close hook failed for ${id}: ${e?.message ?? e}`) }
    }
  }

  /** The wiki fact a promise's close wrote. */
  setFact(id: string, factId: string): void {
    this.db.prepare("UPDATE requests SET fact_id = ? WHERE id = ?").run(factId, id)
  }

  /** Marks it as needing QA (#1188), or no longer (false). Marking it
   *  again after a verdict asks for a new one. Not a touch. */
  setNeedsQa(id: string, needed: boolean, now: number): void {
    this.db.prepare("UPDATE requests SET qa_requested_at = ? WHERE id = ?").run(needed ? now : null, id)
  }

  /** A QA verdict (#1188): kept as the request's latest, and in its
   *  history. Open or closed alike: QA often comes after the done. Not a
   *  touch: a verdict is not progress on the work. */
  recordVerdict(id: string, v: { verdict: QaVerdict; by: string; note: string | null }, now: number): void {
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO request_verdicts (request_id, verdict, by_agent, at, note) VALUES (?, ?, ?, ?, ?)").run(id, v.verdict, v.by, now, v.note)
      this.db.prepare("UPDATE requests SET qa_verdict = ?, qa_by = ?, qa_at = ?, qa_note = ? WHERE id = ?").run(v.verdict, v.by, now, v.note, id)
    })()
  }

  /** Every verdict given on it, oldest first. */
  verdicts(id: string): QaRecord[] {
    return this.db.prepare("SELECT verdict, by_agent AS by, at, note FROM request_verdicts WHERE request_id = ? ORDER BY at, rowid").all(id) as QaRecord[]
  }

  /** Open loops with a checker whose last run is older than `before`
   *  (or that never ran), oldest check first. */
  dueForCheck(before: number, limit = 50): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(OPEN_STATES.length)}) AND close_when IS NOT NULL
         AND (checked_at IS NULL OR checked_at < ?) ORDER BY COALESCE(checked_at, 0), created_at LIMIT ?`,
    ).all(...OPEN_STATES, before, limit).map(toRecord)
  }

  /** Open loops that wait for the checks of a finished run: of its commit,
   *  or of its merge request at any commit (#3873, #3881). */
  waitingOnChecks(run: ChecksArrived): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(OPEN_STATES.length)}) AND close_when IS NOT NULL
         AND json_extract(close_when, '$.kind') = 'checks' AND json_extract(close_when, '$.provider') = ?
       ORDER BY created_at`,
    ).all(...OPEN_STATES, run.provider).map(toRecord).filter((r) => {
      const spec = r.closeWhen
      if (spec?.kind !== "checks") return false
      if (spec.commit === run.commit.toLowerCase()) return true
      const ref = run.number ? parseRef(run.provider, spec.ref) : null
      return !!ref && ref.number === run.number && ref.project.toLowerCase() === run.project.toLowerCase()
    })
  }

  /** Take the check `spec` off an open loop. False when the loop closed or
   *  its check is no longer this one: whoever took it first acts on it. */
  takeCheck(id: string, spec: CloseWhen, now: number): boolean {
    return this.db.prepare(
      `UPDATE requests SET close_when = NULL, verify_state = NULL, verify_detail = NULL, updated_at = ?
       WHERE id = ? AND close_when = ? AND state IN (${placeholders(OPEN_STATES.length)})`,
    ).run(now, id, JSON.stringify(spec), ...OPEN_STATES).changes > 0
  }

  /** Open requests whose home is an issue or merge request and that have
   *  no checker of their own, last looked at before `before` (#1522). A
   *  request waiting on the owner keeps its question and a pick-up not
   *  told yet is the owner's: both are left. A promise is read too
   *  (cause 4): its home closed is its work done. `since`: when it was asked, or last sent back by
   *  the owner; only a home closed after that closes it. */
  homesDue(before: number, limit = 50): Array<{ request: RequestRecord; since: number }> {
    return (this.db.prepare(
      `SELECT * FROM requests WHERE state IN ('in_progress', 'waiting_other', 'needs_attention') AND close_when IS NULL
         AND home_kind = 'issue' AND home_link IS NOT NULL AND pickup_at IS NULL
         AND (checked_at IS NULL OR checked_at < ?) ORDER BY COALESCE(checked_at, 0), created_at LIMIT ?`,
    ).all(before, limit) as any[]).map((row) => ({ request: toRecord(row), since: Math.max(row.created_at, row.sent_back_at ?? 0) }))
  }

  /** The home was read: only the time, so a request with no checker keeps
   *  its verify state (#1522). */
  markHomeChecked(id: string, now: number): void {
    this.db.prepare("UPDATE requests SET checked_at = ? WHERE id = ?").run(now, id)
  }

  /** Open loops past their due time not raised for that due time yet, or
   *  quiet since `quietBefore` (the owner handed one on after it was
   *  raised: it gets the usual quiet time). A touch after the due time no
   *  longer hides it (cause 3): the mark is per due time
   *  (`markDuePushed`), and a new due time is raised again. A loop
   *  waiting on the owner stays in that state and gets one notice per due time (#2085). */
  overdue(now: number, quietBefore: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN ('in_progress', 'waiting_other', 'waiting_owner') AND due_at IS NOT NULL AND due_at < ?
         AND (due_pushed_for IS NULL OR due_pushed_for != due_at OR updated_at < ?)
       ORDER BY due_at, rowid`,
    ).all(now, quietBefore).map(toRecord)
  }

  recordDueGate(id: string, dueAt: number, outcome: "fixed" | "not-fixed" | "covered-by-plan", now: number): void {
    recordGateEvent({
      gate: "due-wake", ruleId: "R4", outcome, ref: id,
      reason: new Date(dueAt).toISOString(), at: now,
    }, this.db)
  }

  noteOwnerDue(request: RequestRecord, line: string, now: number): boolean {
    const { id, dueAt, agentId } = request
    if (dueAt === null) return false
    const { changes } = this.db.prepare(
      `UPDATE requests SET due_line = ?, due_pushed_at = ?, due_pushed_for = due_at
       WHERE id = ? AND state = 'waiting_owner' AND due_at = ?
         AND (due_pushed_for IS NULL OR due_pushed_for != due_at)`,
    ).run(line.slice(0, TEXT_MAX), now, id, dueAt)
    if (!changes) return false
    recordGateEvent({
      gate: "due-wake", ruleId: "R4", outcome: "reported", agent: agentId,
      ref: id, reason: new Date(dueAt).toISOString(), at: now,
    }, this.db)
    return true
  }

  /** A row that is only a job (state 'job', #1861) is not a request: the
   *  job store reads those. */
  get(id: string): RequestRecord | null {
    const row = this.db.prepare("SELECT * FROM requests WHERE id = ? AND kind != 'job'").get(id)
    return row ? toRecord(row) : null
  }

  /** Open requests with a home set (#2150 guest list). The caller matches
   *  the home: a link and a ref of one home are stored as written. */
  openWithHome(limit = 500): RequestRecord[] {
    const rows = this.db.prepare(
      `SELECT * FROM requests WHERE kind != 'job' AND home_link IS NOT NULL AND state IN (${placeholders(OPEN_STATES.length)})
       ORDER BY created_at DESC LIMIT ?`,
    ).all(...OPEN_STATES, limit)
    return rows.map(toRecord)
  }

  /** The request a run, delegation or card belongs to. Never a job row. */
  byLink(kind: LinkKind, ref: string): RequestRecord | null {
    const row = this.db.prepare(
      "SELECT r.* FROM requests r JOIN request_links l ON l.request_id = r.id WHERE l.kind = ? AND l.ref = ? AND r.kind != 'job'",
    ).get(kind, ref)
    return row ? toRecord(row) : null
  }

  /** Every chat request `id` was discussed in (#2467 item 10): its own chat
   *  first, then the chats its linked runs ran in, newest run first.
   *  Without the trace table (a bare test database) only its own chat. */
  chatsOf(id: string): Array<{ channel: string; chatId: string }> {
    const own = this.db.prepare("SELECT channel, chat_id AS chatId FROM requests WHERE id = ?").get(id) as { channel: string; chatId: string } | undefined
    const chats = own ? [own] : []
    try {
      const runs = this.db.prepare(
        `SELECT t.channel, t.chat_id AS chatId FROM request_links l JOIN task_traces t ON t.task_id = l.ref
         WHERE l.request_id = ? AND l.kind = 'run' AND t.channel IS NOT NULL AND t.chat_id IS NOT NULL
         ORDER BY t.started_at DESC LIMIT 20`,
      ).all(id) as Array<{ channel: string; chatId: string }>
      chats.push(...runs)
    } catch {
      // no task_traces table here: the request's own chat is all there is
    }
    return chats
  }

  /** Whether an open request of `agentId` has this forge issue as a home
   *  (#2102): its latest home or any issue link, by address or short ref.
   *  Pull and merge request homes do not count. Another agent's request
   *  does not count (#2112 review): PM opening the issue's request before
   *  Coder's first run does not mean Coder started it in the checkout. */
  openOnIssue(provider: "github" | "gitlab", project: string, number: number, agentId: string): boolean {
    const like = `%${number}%`
    const rows = this.db.prepare(
      `SELECT home_link AS ref FROM requests WHERE agent_id = ? AND home_kind = 'issue' AND home_link LIKE ? AND state IN (${placeholders(OPEN_STATES.length)})
       UNION SELECT l.ref AS ref FROM request_links l JOIN requests r ON r.id = l.request_id
         WHERE r.agent_id = ? AND l.kind = 'issue' AND l.ref LIKE ? AND r.state IN (${placeholders(OPEN_STATES.length)})`,
    ).all(agentId, like, ...OPEN_STATES, agentId, like, ...OPEN_STATES) as Array<{ ref: string }>
    return rows.some((row) => {
      const ref = parseRef(provider, row.ref.trim())
      return !!ref && !ref.mr && ref.number === number && ref.project.toLowerCase() === project.toLowerCase()
    })
  }

  /** Where an issue chat's runs go (#2104), or null when nobody chose.
   *  Chat ids are compared without case. */
  placement(channel: string, chatId: string): Placement | null {
    const row = this.db.prepare("SELECT node, set_by, set_at FROM issue_placements WHERE channel = ? AND chat_id = ?")
      .get(channel, chatId.toLowerCase()) as { node: string; set_by: string; set_at: number } | undefined
    return row ? { node: row.node, setBy: row.set_by, setAt: row.set_at } : null
  }

  /** Writes where an issue chat's runs go: a peer, or LOCAL_PLACEMENT. */
  setPlacement(channel: string, chatId: string, p: Placement): void {
    this.db.prepare(
      `INSERT INTO issue_placements (channel, chat_id, node, set_by, set_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(channel, chat_id) DO UPDATE SET node = excluded.node, set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(channel, chatId.toLowerCase(), p.node, p.setBy, p.setAt)
  }

  /** Puts back what was there before (a move undone): the row, or none. */
  restorePlacement(channel: string, chatId: string, before: Placement | null): void {
    if (before) this.setPlacement(channel, chatId, before)
    else this.clearPlacement(channel, chatId)
  }

  /** "Use the agent's default" (#2104 C-c): no row, so the agent's own
   *  rule (a mapping, else this node) decides again. */
  clearPlacement(channel: string, chatId: string): void {
    this.db.prepare("DELETE FROM issue_placements WHERE channel = ? AND chat_id = ?").run(channel, chatId.toLowerCase())
  }

  /** Nodes holding work left behind by a forced move (#2104 Q4). */
  leftBehind(channel: string, chatId: string): LeftBehind[] {
    const rows = this.db.prepare("SELECT node, pushed_sha, set_by, set_at FROM issue_left_behind WHERE channel = ? AND chat_id = ? ORDER BY set_at")
      .all(channel, chatId.toLowerCase()) as Array<{ node: string; pushed_sha: string | null; set_by: string; set_at: number }>
    return rows.map((r) => ({ node: r.node, pushedSha: r.pushed_sha, setBy: r.set_by, setAt: r.set_at }))
  }

  addLeftBehind(channel: string, chatId: string, l: LeftBehind): void {
    this.db.prepare(
      `INSERT INTO issue_left_behind (channel, chat_id, node, pushed_sha, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(channel, chat_id, node) DO UPDATE SET pushed_sha = excluded.pushed_sha, set_by = excluded.set_by, set_at = excluded.set_at`,
    ).run(channel, chatId.toLowerCase(), l.node, l.pushedSha, l.setBy, l.setAt)
  }

  /** The owner recovered or dropped the work on `node`. True when a row went. */
  dropLeftBehind(channel: string, chatId: string, node: string): boolean {
    return this.db.prepare("DELETE FROM issue_left_behind WHERE channel = ? AND chat_id = ? AND node = ?").run(channel, chatId.toLowerCase(), node).changes > 0
  }

  /** The newest open request homed on an issue named by one of `links`,
   *  compared without case: the CI fix loop's owner of an `agentx/issue-<n>`
   *  branch (#2102). Never a job row. */
  newestOpenOnIssue(links: readonly string[]): RequestRecord | null {
    if (links.length === 0) return null
    const refs = links.map((l) => l.toLowerCase())
    const row = this.db.prepare(
      `SELECT r.* FROM requests r WHERE r.state IN (${placeholders(OPEN_STATES.length)})
         AND (lower(r.home_link) IN (${placeholders(refs.length)})
           OR r.id IN (SELECT request_id FROM request_links WHERE kind = 'issue' AND lower(ref) IN (${placeholders(refs.length)})))
         ORDER BY r.updated_at DESC, r.rowid DESC LIMIT 1`,
    ).get(...OPEN_STATES, ...refs, ...refs)
    return row ? toRecord(row) : null
  }

  /** `agent`: who a delegation went to (#1522). */
  link(requestId: string, kind: LinkKind, ref: string, now: number, agent: string | null = null): void {
    this.db.prepare("INSERT OR IGNORE INTO request_links (request_id, kind, ref, at, agent) VALUES (?, ?, ?, ?, ?)").run(requestId, kind, ref, now, agent)
  }

  /** Delegation links kept before the agent was (#1520): filled from the
   *  delegation log, delegation id → callee. Returns how many were filled. */
  fillLinkAgents(agents: Map<string, string>): number {
    const fill = this.db.prepare("UPDATE request_links SET agent = ? WHERE kind = 'delegation' AND ref = ? AND agent IS NULL")
    let n = 0
    this.db.transaction(() => {
      for (const [ref, agent] of agents) n += fill.run(agent, ref).changes
    })()
    return n
  }

  /** The owner wrote again in the chat (#1520): requests of that agent
   *  waiting on the owner there since before go back to work, and the
   *  settle and quiet rules follow them from there. Promises are left:
   *  their own check follows them, and so are requests with a decision
   *  card not yet decided: the card's answer moves them. A card linked
   *  before its ending was kept counts as undecided. A close as superseded
   *  the owner is asked about (#2082) waits for their answer on the
   *  request itself: a word in the chat is not a yes or a no. Returns the
   *  ids moved. */
  releaseOwnerWaits(agentId: string, channel: string, chatId: string, now: number): string[] {
    const ids = (this.db.prepare(
      `SELECT r.id FROM requests r WHERE r.agent_id = ? AND r.channel = ? AND r.chat_id = ? AND r.state = 'waiting_owner'
         AND COALESCE(r.promise, 0) = 0 AND COALESCE(r.state_changed_at, r.updated_at) < ? AND COALESCE(r.owner_check, '') != '${OWNER_ASKED}'
         AND NOT EXISTS (SELECT 1 FROM request_links l WHERE l.request_id = r.id AND l.kind = 'card' AND l.ended IS NULL)`,
    ).all(agentId, channel, chatId, now) as Array<{ id: string }>).map((r) => r.id)
    for (const id of ids) this.progress(id, now)
    return ids
  }

  /** The owner commented on the request from the Wall (#1316): kept as a
   *  "comment" link, its words in the link's proof column. */
  comment(requestId: string, ref: string, text: string, now: number, max = COMMENT_MAX): void {
    this.db.prepare("INSERT OR IGNORE INTO request_links (request_id, kind, ref, at, proof) VALUES (?, 'comment', ?, ?, ?)")
      .run(requestId, ref, now, text.slice(0, max))
  }

  /** How the linked work ended ("done", "waiting", "error"…), and the
   *  link its answer gave as proof, if any (#1138), with the answer's
   *  words when it gave one (#2122). */
  endLink(kind: LinkKind, ref: string, ended: string, proof: string | null, now: number, answer: string | null = null): void {
    this.db.prepare("UPDATE request_links SET ended = ?, ended_at = ?, proof = ?, answer = ? WHERE kind = ? AND ref = ?")
      .run(ended, now, proof ? proof.slice(0, HOME_LINK_MAX) : null, proof && answer ? answer.slice(0, REASON_MAX) : null, kind, ref)
  }

  /** The owner sent the request back (a reply on it, a hand-off, a
   *  pick-up): work that came back before is no longer what finishes it.
   *  Only work handed on and done after that can settle the request, with
   *  its own link (#1138). */
  private supersedeHandBacks(id: string): void {
    this.db.prepare("UPDATE request_links SET ended = 'superseded' WHERE request_id = ? AND kind = 'delegation' AND ended = 'done'").run(id)
  }

  /** Requests whose handed-on work all came back done (#1138): at least
   *  one delegation done since the owner last sent it back, and none that
   *  is still out, waiting, failed or from before endings were kept.
   *  Superseded ones count for neither. In progress and quiet since
   *  `before`, or raised only for being past its due time (#1214) or for a
   *  hand-off that did not end done (#1520), with that work back since
   *  before `before`. A due time is the agent's own
   *  (its accept, its estimate, a wait it reported): the owner's due times
   *  are promises, which are left out. So are loops with a checker, a
   *  pick-up the agent has not been told about yet, and anything with a
   *  follow-up workflow, which may still be running and reports its own end. */
  handedBack(before: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT r.* FROM requests r
        WHERE (
            (r.state = 'in_progress' AND r.updated_at < ?)
            OR (r.state = 'needs_attention' AND ${settleableAttention("r.attention_reason")}
                AND (SELECT MAX(l.ended_at) FROM request_links l WHERE l.request_id = r.id AND l.kind = 'delegation' AND l.ended = 'done') < ?)
          )
          AND ${CAME_BACK}
        ORDER BY r.created_at, r.rowid`,
    ).all(before, before).map(toRecord)
  }

  /** The request's handed-on work all came back done, as handedBack reads
   *  it, however long ago (#1214). */
  cameBack(id: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM requests r WHERE r.id = ? AND ${CAME_BACK}`).get(id)
  }

  /** What the request still asks the owner, in words, or null (retro
   *  01M6VAK5): its last own reply asks the owner with tap answers (quick
   *  replies, reply buttons, a poll) and none of them came back in that
   *  chat since. Any later message does not count: one chat carries many
   *  topics (req-01M6VAK5's chat had three unrelated ones before it
   *  settled). A typed answer is not matched either: the request stays
   *  held, goes quiet and comes back to the owner, which is the safe side.
   *  The waiting_owner state itself never settles (settle). */
  ownerWait(id: string): string | null {
    const answer = this.lastAnswer(id)
    if (!answer) return null
    const ui = extractUiDirective(answer.text).ui
    if (!ui?.quickReplies?.length && !ui?.replies?.length && !ui?.poll) return null
    const r = this.get(id)
    if (!r) return null
    const norm = (s: string) => s.trim().toLowerCase()
    const offered = new Set([...(ui.quickReplies ?? []), ...(ui.replies ?? []).map((b) => b.reply)].map(norm))
    const later = this.db.prepare(
      "SELECT text FROM requests WHERE agent_id = ? AND channel = ? AND chat_id = ? AND created_at > ? AND id != ? ORDER BY created_at LIMIT 200",
    ).all(r.agentId, r.channel, r.chatId, answer.at, id) as Array<{ text: string }>
    return later.some((m) => offered.has(norm(m.text))) ? null : "its last reply asks the owner and no answer came in that chat"
  }

  /** The newest proof link the request's delegations brought back since
   *  the owner last sent it back. */
  handBackProof(requestId: string): { proof: string; ref: string; answer: string | null } | null {
    const row = this.db.prepare(
      `SELECT proof, ref, answer FROM request_links WHERE request_id = ? AND kind = 'delegation' AND ended = 'done' AND proof IS NOT NULL ORDER BY ended_at DESC, rowid DESC LIMIT 1`,
    ).get(requestId) as { proof: string; ref: string; answer: string | null } | undefined
    return row ?? null
  }

  /** Settled (#1138): the handed work came back done and nobody closed
   *  it. Closed as done with the delegate's link, unverified: nothing
   *  checked the link. Without a link it is not closed: the
   *  sweep asks its agent for the proof instead. Only from in progress, or
   *  raised for being overdue (#1214) or for a hand-off that did not end
   *  done (#1520): anything that moved since it was read is left.
   *  `verify` is what opening the link found (#2122, proof-link.ts): a
   *  link that checked out is recorded verified; without it, or when it
   *  did not, the close stays unverified with the reason. */
  settle(id: string, proof: string | null, detail: string, now: number, verify?: { state: "verified" | "unverified"; detail: string }): boolean {
    const evidence = (proof ?? "").trim().slice(0, REASON_MAX)
    if (!evidence) return false
    const state = verify?.state ?? "unverified"
    const text = verify?.detail ? `${detail} ${verify.detail}` : detail
    const settled = this.move(id, "request:settle",
      `UPDATE requests SET state = 'done', ${jobClosed("done")}, closed_at = ?, updated_at = ?, state_changed_at = ?, evidence = ?, close_reason = NULL,
         verified_at = COALESCE(?, verified_at), verify_state = ?, verify_detail = ?, closed_by = 'settle', owner_check = 'pending', owner_check_at = NULL, owner_check_note = NULL
       WHERE id = ? AND (state = 'in_progress' OR (state = 'needs_attention' AND ${settleableAttention("attention_reason")})) AND ${NOT_STANDING}`,
      [now, now, now, evidence, state === "verified" ? now : null, state, text.slice(0, REASON_MAX), id])
    if (settled) {
      this.typeIfMissing(id)
      this.settledDone(id)
      this.closedDone(id)
    }
    return settled
  }

  /** Marks that the agent is asked for the proof of the newest hand-back.
   *  True only the first time for that hand-back: a later one
   *  that also came back without a link is asked again. */
  markHandBackAsked(id: string): boolean {
    const newest = "(SELECT MAX(l.ended_at) FROM request_links l WHERE l.request_id = requests.id AND l.kind = 'delegation' AND l.ended = 'done')"
    return this.db.prepare(
      `UPDATE requests SET handback_asked_for = ${newest} WHERE id = ? AND ${newest} IS NOT NULL
         AND (handback_asked_for IS NULL OR handback_asked_for < ${newest})`,
    ).run(id).changes > 0
  }

  links(requestId: string): Array<{ kind: LinkKind; ref: string; at: number }> {
    return this.db.prepare("SELECT kind, ref, at FROM request_links WHERE request_id = ? ORDER BY at, rowid").all(requestId) as any
  }

  /** The agent's newest answer under this request: the final reply of its
   *  latest linked run that has one. Null when nothing was recorded, or
   *  when this database has no traces. */
  lastAnswer(requestId: string): { agentId: string; text: string; at: number } | null {
    try {
      const row = this.db.prepare(
        `SELECT t.agent_id AS agentId, t.final_response AS text, COALESCE(t.finished_at, t.started_at) AS at
         FROM request_links l JOIN task_traces t ON t.task_id = l.ref
         WHERE l.request_id = ? AND l.kind = 'run' AND t.final_response IS NOT NULL AND t.final_response != ''
         ORDER BY t.started_at DESC LIMIT 1`,
      ).get(requestId) as { agentId: string; text: string; at: number } | undefined
      return row ?? null
    } catch {
      return null
    }
  }

  /** Something happened under this request: it is not quiet. */
  touch(id: string, now: number): void {
    this.db.prepare("UPDATE requests SET updated_at = ? WHERE id = ?").run(now, id)
  }

  /** Work is under way. Opens a candidate; clears an earlier "needs
   *  attention" so a later failure is raised again. Closed stays closed. */
  progress(id: string, now: number, state: "in_progress" | "waiting_other" = "in_progress"): void {
    // A need written for the owner's answer is met once work goes on (#1126).
    this.move(id, "request:progress",
      `UPDATE requests SET ${STATE_CHANGED}, state = ?, kind = 'request', ${state === "in_progress" ? JOB_IN_PROGRESS : JOB_WAITING_OTHER},
         updated_at = ?, attention_reason = NULL, notified_at = NULL, question = NULL, due_line = NULL,
         need = CASE WHEN state IN ('waiting_owner', 'needs_attention') THEN NULL ELSE need END, ${ASK_ENDS}
       WHERE id = ? AND kind != 'job' AND state NOT IN (${placeholders(CLOSED_STATES.length)})`,
      [state, now, state, now, id, ...CLOSED_STATES])
  }

  /** The next step is the owner's answer. What it needs from the owner is
   *  now that answer: a need written for the work before is dropped
   *  unless the agent gives a new one (#1126). */
  waitOnOwner(id: string, question: string, now: number, need: string | null = null): void {
    const before = this.needsOwnerHooks.size ? this.get(id)?.state : undefined
    this.move(id, "request:waitOnOwner",
      `UPDATE requests SET ${STATE_CHANGED}, state = 'waiting_owner', kind = 'request', ${JOB_WAITING_OWNER},
         updated_at = ?, question = ?, need = ?, attention_reason = NULL, notified_at = NULL, ${ASK_ENDS}
       WHERE id = ? AND kind != 'job' AND state NOT IN (${placeholders(CLOSED_STATES.length)})`,
      ["waiting_owner", now, now, question.slice(0, TEXT_MAX), need, id, ...CLOSED_STATES])
    if (before !== undefined && before !== "waiting_owner") this.needsOwner(id, "waiting_owner")
  }

  /** One move of a request row: its job state and its label in one
   *  UPDATE, checked by transition() (#3194). True when the row changed. */
  private move(id: string, by: string, sql: string, params: unknown[]): boolean {
    return transition(this.db, { id, by, sql, params }).changed
  }

  private needsOwnerHooks = new Set<(r: RequestRecord, state: "waiting_owner" | "needs_attention") => void>()

  /** Called when a request starts waiting on the owner or needing his
   *  attention (#2265), with the request after the change. Returns the
   *  function that removes it. */
  onNeedsOwner(fn: (r: RequestRecord, state: "waiting_owner" | "needs_attention") => void): () => void {
    this.needsOwnerHooks.add(fn)
    return () => { this.needsOwnerHooks.delete(fn) }
  }

  private needsOwner(id: string, state: "waiting_owner" | "needs_attention"): void {
    if (!this.needsOwnerHooks.size) return
    const r = this.get(id)
    if (r?.state === state) for (const fn of this.needsOwnerHooks) fn(r, state)
  }

  /** The work failed, timed out, was cut off, or went quiet. A request
   *  already waiting for attention keeps its first reason and is not
   *  raised a second time. */
  needsAttention(id: string, reason: string, now: number): boolean {
    const changed = this.move(id, "request:needsAttention",
      `UPDATE requests SET state = 'needs_attention', kind = 'request', ${JOB_ATTENTION}, updated_at = ?, state_changed_at = ?, attention_reason = ?, notified_at = NULL,
         due_line = NULL
       WHERE id = ? AND kind != 'job' AND state NOT IN ('needs_attention', 'job', ${placeholders(CLOSED_STATES.length)})`,
      [now, now, reason.replace(/\s+/g, " ").trim().slice(0, REASON_MAX), id, ...CLOSED_STATES])
    if (changed) {
      this.signal("request_stalled", id, reason, now)
      this.needsOwner(id, "needs_attention")
    }
    return changed
  }

  // --- Proof per deliverable (close-proof.ts, #692) ---

  /** Runs `fn` in one transaction. */
  tx<T>(fn: () => T): T {
    return this.db.transaction(fn)()
  }

  /** What the owner's words ask for, as read by the model, or
   *  "unreadable". Only while the list is still unread. */
  setDeliverables(id: string, list: string[] | "unreadable"): boolean {
    const v = list === "unreadable" ? list : JSON.stringify(list)
    return this.db.prepare("UPDATE requests SET deliverables = ? WHERE id = ? AND deliverables IS NULL").run(v, id).changes > 0
  }

  /** Adds proof links. One already kept (same deliverable, same link) is
   *  not added again. Returns how many were new. */
  addProofs(id: string, proofs: Array<{ deliverable: string; link: string }>, now: number): number {
    return this.tx(() => {
      const kept = this.get(id)?.deliverableProofs ?? []
      const key = (p: { deliverable: string; link: string }) => `${p.deliverable.toLowerCase()}\u0000${p.link}`
      const seen = new Set(kept.map(key))
      const fresh = proofs.filter((p) => !seen.has(key(p)) && seen.add(key(p)))
      if (!fresh.length) return 0
      this.db.prepare("UPDATE requests SET deliverable_proofs = ? WHERE id = ?")
        .run(JSON.stringify([...kept, ...fresh.map((p) => ({ deliverable: p.deliverable, link: p.link, at: now }))]), id)
      return fresh.length
    })
  }

  /** The agent was told which deliverables need a link (at), or the
   *  telling failed (null). */
  markProofAsked(id: string, at: number | null): void {
    this.db.prepare("UPDATE requests SET proof_asked_at = ? WHERE id = ?").run(at, id)
  }

  /** Writes the close_proof_missing signal once per request. */
  signalProofMissing(id: string, detail: string, now: number): boolean {
    const first = this.db.prepare("UPDATE requests SET proof_signalled_at = ? WHERE id = ? AND proof_signalled_at IS NULL").run(now, id).changes > 0
    if (first) this.signal("close_proof_missing", id, detail, now)
    return first
  }

  /** Open requests whose words are not read yet and that can close on
   *  their own (a checker or an issue home), oldest first. */
  deliverablesDue(limit: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(OPEN_STATES.length)}) AND deliverables IS NULL
         AND (close_when IS NOT NULL OR (home_kind = 'issue' AND home_link IS NOT NULL)) ORDER BY created_at, rowid LIMIT ?`,
    ).all(...OPEN_STATES, limit).map(toRecord)
  }

  /** A failure signal about this request (src/improve/signals.ts). */
  private signal(kind: SignalKind, id: string, detail: string | null, now: number): void {
    const agentId = (this.db.prepare("SELECT agent_id FROM requests WHERE id = ?").get(id) as { agent_id?: string } | undefined)?.agent_id ?? null
    recordSignal(this.db, { kind, agentId, ref: id, detail }, now)
  }

  /** Mark it a standing order: from then on only the owner
   *  closes it. Open requests only. Not a touch. */
  setStanding(id: string, order: StandingOrder): boolean {
    return this.db.prepare(
      `UPDATE requests SET standing = ? WHERE id = ? AND kind = 'request' AND state NOT IN (${placeholders(CLOSED_STATES.length)})`,
    ).run(JSON.stringify(order), id, ...CLOSED_STATES).changes > 0
  }

  /** Close it: done needs evidence, declined and dropped need a reason.
   *  A done may carry a typed proof (#1138 D), kept beside the evidence.
   *  A decline or drop as superseded (#2082) carries the link to what
   *  replaced it as a link proof, kept the same way. */
  close(
    id: string, state: ClosedState, detail: string, now: number, proof: Proof | null = null, by: string | null = null, kind: CloseKind | null = null,
    verify?: { state: "verified" | "unverified"; detail: string },
  ): boolean {
    const text = detail.trim()
    if (!text) throw new Error(state === "done" ? "a finished request needs a link to the evidence" : `a ${state} request needs a reason`)
    if (kind === "superseded" && state === "done") throw new Error("only a decline or a drop can be superseded")
    if (kind === "superseded" && (proof?.kind !== "link" || !/^https?:\/\/\S+$/i.test(proof.value))) {
      throw new Error("a close as superseded needs a link (http or https) to the newer work or the owner's later instruction")
    }
    const kept = (state === "done" || kind === "superseded") && proof ? JSON.stringify(proof) : null
    // A close not made by the owner waits for the owner-words check.
    // The owner's own close needs none, and says so (#2467 item 11).
    const check = by === OWNER_BY ? "skipped" : by ? "pending" : null
    // A standing order is ended by the owner alone.
    // A decline is the job state dropped with `declined` set, in the same
    // UPDATE (#3194 S13), so it never reads as a drop.
    const closed = this.move(id, `request:close:${state}`,
      `UPDATE requests SET state = ?, kind = 'request', ${jobClosed(state)}, closed_at = ?, updated_at = ?, state_changed_at = ?, evidence = ?, close_reason = ?, proof = ?, close_kind = ?,
         closed_by = ?, owner_check = ?, owner_check_at = NULL, owner_check_note = NULL
       WHERE id = ? AND kind != 'job' AND state NOT IN (${placeholders(CLOSED_STATES.length)})${by === OWNER_BY ? "" : ` AND ${NOT_STANDING}`}`,
      [state, now, now, now, state === "done" ? text.slice(0, REASON_MAX) : null, state === "done" ? null : text.slice(0, REASON_MAX), kept, kind,
        by, check, id, ...CLOSED_STATES])
    if (closed && by === OWNER_BY) this.db.prepare("UPDATE requests SET owner_check_at = ?, owner_check_note = 'closed by the owner' WHERE id = ?").run(now, id)
    if (closed && state === "done") {
      // What opening its proof links found (#2122), before the done hooks
      // read it: a promise's fact says who checked it.
      if (verify) this.db.prepare("UPDATE requests SET checked_at = ?, verified_at = ?, verify_state = ?, verify_detail = ? WHERE id = ?")
        .run(now, verify.state === "verified" ? now : null, verify.state, verify.detail.slice(0, REASON_MAX), id)
      // No check ran: the close says so, instead of an empty field (#2467
      // item 11). What an earlier check said stays.
      else this.db.prepare("UPDATE requests SET verify_state = 'unverified', verify_detail = ? WHERE id = ? AND verify_state IS NULL")
        .run(by === OWNER_BY ? "no check ran: the owner closed it" : `no check ran: closed on the word of ${by ?? "the daemon"}`, id)
      this.typeIfMissing(id)
      this.done(id)
    }
    if (closed) this.closedDone(id)
    return closed
  }

  /** Closes waiting for the owner-words check, oldest first: closed at
   *  or after `since`, at most `limit`. */
  pendingOwnerChecks(since: number, limit: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE owner_check = 'pending' AND closed_at >= ? AND state IN (${placeholders(CLOSED_STATES.length)})
       ORDER BY closed_at, rowid LIMIT ?`,
    ).all(since, ...CLOSED_STATES, limit).map(toRecord)
  }

  /** Closes before `before` that still wait for the check: marked as not
   *  judged, with why, so none stays open for good (#2467 item 11). */
  skipOwnerChecks(before: number, note: string, now: number): number {
    return this.db.prepare(
      `UPDATE requests SET owner_check = 'skipped', owner_check_at = ?, owner_check_note = ?
       WHERE owner_check = 'pending' AND closed_at < ? AND state IN (${placeholders(CLOSED_STATES.length)})`,
    ).run(now, note, before, ...CLOSED_STATES).changes
  }

  /** Record the check's verdict on a close. Only while that close stands. */
  setOwnerCheck(id: string, verdict: "match" | "unclear" | "skipped", note: string | null, now: number): void {
    this.db.prepare(
      `UPDATE requests SET owner_check = ?, owner_check_at = ?, owner_check_note = ? WHERE id = ? AND owner_check = 'pending'`,
    ).run(verdict, now, note ? note.replace(/\s+/g, " ").trim().slice(0, REASON_MAX) : null, id)
  }

  /** The check found the close does not match the owner's words: the
   *  request opens again as needing attention, so the requests check tells
   *  the owner once. How it was closed stays in evidence / close_reason.
   *
   *  retro:01M7RHM4763Q09HY7ATFT77DX1 — the proof links of the close just
   *  judged are cleared, so the next close is judged on its own links only
   *  (Acme 562 was reopened 3 times on an earlier close's stale links).
   *  Cleared here, not on done: links given by `step` after this reopen and
   *  before the next done belong to the new round and stay. The read
   *  deliverables stay (the owner's words did not change); the signal mark
   *  stays (once per request). */
  reopenForOwnerCheck(id: string, reason: string, now: number): boolean {
    const why = reason.replace(/\s+/g, " ").trim().slice(0, REASON_MAX)
    const reopened = this.move(id, "request:reopenForOwnerCheck",
      `UPDATE requests SET ${STATE_CHANGED}, state = 'needs_attention', job_state = 'blocked', declined = 0, closed_at = NULL, updated_at = ?, attention_reason = ?, notified_at = NULL,
         owner_check = 'mismatch', owner_check_at = ?, owner_check_note = ?, deliverable_proofs = NULL, proof_asked_at = NULL,
         owner_reopens = COALESCE(owner_reopens, 0) + 1
       WHERE id = ? AND owner_check = 'pending' AND state IN (${placeholders(CLOSED_STATES.length)})`,
      ["needs_attention", now, now, why, now, why, id, ...CLOSED_STATES])
    // The count is in the signal (#2056): a loop shows as reopen 1, 2, ...
    if (reopened) this.signal("owner_check_mismatch", id, `reopen ${this.get(id)?.ownerReopens ?? 1}: ${why}`, now)
    if (reopened) this.checkReopened(id)
    return reopened
  }

  private reopenedHooks = new Set<(r: RequestRecord) => void>()

  /** Called after the owner-words check reopens a closed request (#2281),
   *  with the request after the reopen (`ownerReopens` counts this one).
   *  Not on the owner's own reopen: he knows. Returns the function that
   *  removes it. */
  onReopened(fn: (r: RequestRecord) => void): () => void {
    this.reopenedHooks.add(fn)
    return () => { this.reopenedHooks.delete(fn) }
  }

  private checkReopened(id: string): void {
    if (!this.reopenedHooks.size) return
    const r = this.get(id)
    if (r) for (const fn of this.reopenedHooks) fn(r)
  }

  /** A close as superseded after the check already reopened it (#2082):
   *  not judged again, and not reopened again. The request waits on the
   *  owner with one question; how it was closed (reason, link) stays.
   *  Their close (the Hub, the terminal) is the yes; their reply sends it
   *  back to its agent with their words. True only for the call that
   *  asked, so the owner is told once. */
  askOwnerOnClose(id: string, question: string, need: string, now: number): boolean {
    const q = question.replace(/\s+/g, " ").trim().slice(0, REASON_MAX)
    const asked = this.move(id, "request:askOwnerOnClose",
      `UPDATE requests SET ${STATE_CHANGED}, state = 'waiting_owner', ${JOB_WAITING_OWNER}, declined = 0, closed_at = NULL, updated_at = ?, question = ?, need = ?,
         attention_reason = NULL, notified_at = NULL, owner_check = '${OWNER_ASKED}', owner_check_at = ?, owner_check_note = ?
       WHERE id = ? AND owner_check = 'pending' AND state IN (${placeholders(CLOSED_STATES.length)})`,
      ["waiting_owner", now, now, q, need.slice(0, REASON_MAX), now, q, id, ...CLOSED_STATES])
    if (asked) this.needsOwner(id, "waiting_owner")
    return asked
  }

  /** The check found a mismatch again after the reopen limit (#2056): the
   *  close stands, marked a mismatch so it is not judged again. True only
   *  for the call that marked it, so the owner is told once. */
  holdOwnerMismatch(id: string, reason: string, now: number): boolean {
    const why = reason.replace(/\s+/g, " ").trim().slice(0, REASON_MAX)
    const held = this.db.prepare(
      `UPDATE requests SET owner_check = 'mismatch', owner_check_at = ?, owner_check_note = ?
       WHERE id = ? AND owner_check = 'pending' AND state IN (${placeholders(CLOSED_STATES.length)})`,
    ).run(now, why, id, ...CLOSED_STATES).changes > 0
    if (held) this.signal("owner_check_mismatch", id, `kept closed after ${this.get(id)?.ownerReopens ?? 0} reopens: ${why}`, now)
    return held
  }

  /** A candidate whose turn ended with nothing left to follow. */
  discardCandidate(id: string): boolean {
    return this.db.prepare("DELETE FROM requests WHERE id = ? AND kind = 'candidate'").run(id).changes > 0
  }

  /** Open requests, oldest first. */
  listOpen(): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(OPEN_STATES.length)}) ORDER BY created_at, rowid`,
    ).all(...OPEN_STATES).map(toRecord)
  }

  /** Requests in these states that nothing has touched since `before`.
   *  A loop with a due time is judged by that, not by quiet (#1039). */
  quietSince(states: RequestState[], before: number): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(states.length)}) AND updated_at < ? AND due_at IS NULL ORDER BY created_at, rowid`,
    ).all(...states, before).map(toRecord)
  }

  /** Requests that need attention and were not raised yet. */
  awaitingNotice(): RequestRecord[] {
    return this.db.prepare(
      "SELECT * FROM requests WHERE state = 'needs_attention' AND notified_at IS NULL ORDER BY created_at, rowid",
    ).all().map(toRecord)
  }

  markNotified(id: string, now: number | null): void {
    this.db.prepare("UPDATE requests SET notified_at = ? WHERE id = ?").run(now, id)
  }

  /** Requests in one state, oldest first. */
  listByState(state: RequestState): RequestRecord[] {
    return this.db.prepare("SELECT * FROM requests WHERE state = ? ORDER BY created_at, rowid").all(state).map(toRecord)
  }

  /** Requests closed since `since`, newest first. */
  listClosedSince(since: number, limit = 50): RequestRecord[] {
    return this.db.prepare(
      `SELECT * FROM requests WHERE state IN (${placeholders(CLOSED_STATES.length)}) AND closed_at >= ? ORDER BY closed_at DESC, rowid DESC LIMIT ?`,
    ).all(...CLOSED_STATES, since, limit).map(toRecord)
  }

  /** Records where the work lives: the column holds the latest, the links
   *  keep every one. touch: false keeps updated_at, for calls that must
   *  not count as progress. */
  setHome(id: string, home: RequestHome, now: number, opts: { touch?: boolean } = {}): void {
    const link = home.link.slice(0, HOME_LINK_MAX)
    if (opts.touch === false) {
      this.db.prepare("UPDATE requests SET home_kind = ?, home_link = ? WHERE id = ?").run(home.kind, link, id)
    } else {
      this.db.prepare("UPDATE requests SET home_kind = ?, home_link = ?, updated_at = ? WHERE id = ?")
        .run(home.kind, link, now, id)
    }
    this.linkHome(id, home, now)
  }

  private linkHome(id: string, home: RequestHome, now: number): void {
    if ((HOME_LINK_KINDS as readonly string[]).includes(home.kind)) this.link(id, home.kind as HomeLinkKind, home.link.slice(0, HOME_LINK_MAX), now)
  }

  /** Requests by state and age, for GET /requests (#394), and by QA
   *  (#1188). Oldest first;
   *  `newest` keeps the newest `limit` instead of the oldest. `total`
   *  counts every match, so a caller can page with `offset`. */
  query(q: { states: readonly RequestState[]; since?: number; closedSince?: number; qa?: QaFilter; project?: string | null; limit: number; offset?: number; newest?: boolean }): { items: RequestRecord[]; total: number } {
    const where = [`state IN (${placeholders(q.states.length)})`]
    const args: unknown[] = [...q.states]
    // By project (#2587): null is "No project"; unset is any.
    if (q.project === null) where.push("project IS NULL")
    else if (q.project !== undefined) { where.push("project = ?"); args.push(q.project) }
    if (q.since !== undefined) { where.push("created_at >= ?"); args.push(q.since) }
    if (q.closedSince !== undefined) { where.push("closed_at >= ?"); args.push(q.closedSince) }
    // QA (#1188): awaiting sign-off, or the latest verdict is this one.
    if (q.qa === "awaiting") where.push(AWAITING_QA)
    else if (q.qa) { where.push("qa_verdict = ?"); args.push(q.qa) }
    const sql = where.join(" AND ")
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${sql}`).get(...args) as { n: number }).n
    const order = q.newest ? "DESC" : "ASC"
    const items = this.db.prepare(`SELECT * FROM requests WHERE ${sql} ORDER BY created_at ${order}, rowid ${order} LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset ?? 0).map(toRecord)
    return { items: q.newest ? items.reverse() : items, total }
  }

  /** The owner said "pick it up again": back in progress, and the agent
   *  is to be told at the next check. `resend`: the requests check sends
   *  it back on its own (#1542), only if it never did before, and marks it. */
  requestPickup(id: string, now: number, opts: { resend?: boolean } = {}): boolean {
    return this.db.transaction(() => {
      const moved = this.move(id, opts.resend ? "request:resend" : "request:pickup",
        `UPDATE requests SET state = 'in_progress', ${opts.resend ? RESEND_KEEPS_HOLD : `${LIFT_HOLD_NOTE}, ${JOB_IN_PROGRESS}`}, updated_at = ?, state_changed_at = ?, attention_reason = NULL, notified_at = NULL,
           pickup_at = ?, need = NULL ${opts.resend ? ", resent_at = ?" : ""}
         WHERE id = ? AND state = 'needs_attention'${opts.resend ? " AND resent_at IS NULL" : ""}`,
        [now, now, now, ...(opts.resend ? [now] : []), id])
      if (moved) this.supersedeHandBacks(id)
      return moved
    })()
  }

  /** Takes back a pick-up mark another path took over (the job's wake,
   *  #1861): the request stays in progress, no pick-up turn starts. */
  dropPickup(id: string): boolean {
    return this.db.prepare("UPDATE requests SET pickup_at = NULL WHERE id = ? AND pickup_at IS NOT NULL").run(id).changes > 0
  }

  /** The owner replied, or handed it to an agent (the same or another):
   *  that agent has it, in progress, and is told at the next check. Any
   *  open request, not only one that needs attention. The agent it was
   *  asked of is kept from the first time: channel and chat stay its own. */
  handOff(id: string, agentId: string, note: string, now: number, max = TEXT_MAX): boolean {
    return this.db.transaction(() => {
      // Asked whether an agent's close as superseded stands (#2082): a
      // reply is the owner's no, so the closed work goes back (#2126).
      const asked = (this.db.prepare("SELECT owner_check FROM requests WHERE id = ?").get(id) as { owner_check?: string | null } | undefined)?.owner_check === OWNER_ASKED
      const moved = this.move(id, "request:handOff",
        `UPDATE requests SET ${STATE_CHANGED}, agent_id = ?, state = 'in_progress', ${LIFT_HOLD_NOTE}, ${JOB_IN_PROGRESS}, updated_at = ?, attention_reason = NULL, notified_at = NULL,
           due_line = NULL, question = NULL, need = NULL, pickup_at = ?, owner_note = ?, note_said = NULL, asked_agent = COALESCE(asked_agent, agent_id), ${PROOF_RESET}, ${ASK_ENDS}
         WHERE id = ? AND state IN (${placeholders(OPEN_STATES.length)})`,
        ["in_progress", now, agentId, now, now, note.trim().slice(0, max) || null, id, ...OPEN_STATES])
      if (moved) this.supersedeHandBacks(id)
      if (moved && asked) this.ownerSentBack(id, note, now, max)
      return moved
    })()
  }

  /** The owner sent closed work back (#2126): the clearest sign the close
   *  was wrong. One `owner_reopened` signal, with the owner's words. Only
   *  the owner's paths call it, never an agent or an automatic check. */
  private ownerSentBack(id: string, words: string, now: number, max = TEXT_MAX): void {
    this.signal("owner_reopened", id, words.trim().slice(0, max) || null, now)
  }

  /** The owner commented on a closed post (#1355): it opens again, in
   *  progress, with the comment as the owner's note, for its agent to pick
   *  up at the next check. How it was closed is kept until it closes again. */
  reopen(id: string, note: string, now: number, max = TEXT_MAX): boolean {
    const reopened = this.move(id, "request:reopen",
      `UPDATE requests SET ${STATE_CHANGED}, state = 'in_progress', job_state = 'working', declined = 0, waiting_on = NULL, closed_at = NULL, updated_at = ?,
         attention_reason = NULL, notified_at = NULL, due_line = NULL,
         question = NULL, need = NULL, pickup_at = ?, owner_note = ?, note_said = NULL, ${PROOF_RESET}
       WHERE id = ? AND state IN (${placeholders(CLOSED_STATES.length)})`,
      ["in_progress", now, now, now, note.trim().slice(0, max) || null, id, ...CLOSED_STATES])
    if (reopened) this.ownerSentBack(id, note, now, max)
    return reopened
  }

  /** This note of the owner is given to the agent in a pick-up, or (false)
   *  was not after all. Only while it is still the note on the request: a
   *  reply written since has its own pick-up and its own mark. */
  setNoteSaid(id: string, note: string, said: boolean): void {
    this.db.prepare(`UPDATE requests SET note_said = ? WHERE id = ? AND owner_note = ?${said ? " AND pickup_at IS NULL" : ""}`).run(said ? 1 : null, id, note)
  }

  /** Requests whose agent has not been told to pick them up yet. Each is
   *  returned once. One statement: a mark the dashboard (another process)
   *  writes meanwhile is either returned here or kept for the next read. */
  takePickups(): RequestRecord[] {
    return this.db.prepare("UPDATE requests SET sent_back_at = pickup_at, pickup_at = NULL WHERE pickup_at IS NOT NULL RETURNING *").all()
      .map(toRecord)
      .filter((r) => r.state === "in_progress")
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  /** Every request asked since `since` (candidates and job rows of other
   *  doors, #1861, left out), for the
   *  daily flow (#1542): only what the count needs. */
  flowRows(since: number): Array<{ state: RequestState; createdAt: number; closeReason: string | null; resentAt: number | null }> {
    return this.db.prepare(
      `SELECT state, created_at AS createdAt, close_reason AS closeReason, resent_at AS resentAt
       FROM requests WHERE created_at >= ? AND kind = 'request' ORDER BY created_at, rowid`,
    ).all(since) as any
  }

  /** Delete closed requests older than `before`. Open ones never age out. */
  pruneClosed(before: number): number {
    return this.db.prepare(
      `DELETE FROM requests WHERE state IN (${placeholders(CLOSED_STATES.length)}) AND closed_at < ?`,
    ).run(...CLOSED_STATES, before).changes
  }
}
