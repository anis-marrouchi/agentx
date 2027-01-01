import type Database from "better-sqlite3"
import { busyHoursOf, shareAt } from "./busy"
import { EstimateCache, factorOf, type AgentFactor, type EstimateRow } from "./estimates"
import { combinationInWords, type LabelEstimate } from "./label-estimates"
import { estimateForAsk } from "./label-store"
import { SlotStore, type DueSource } from "./slot-store"
import { describeMoves, fit, isoOf, MAX_ESTIMATE_MINUTES, movesBy, place, PRIORITIES, utc, type Move, type Priority, type QueueItem, type SlotAnswer, type SlotInputs, type SlotOptions } from "./slots"

// --- The daemon gives the due time (#1909) ---
//
// A promise or an accept registers the work (estimateMinutes, priority)
// and the daemon answers with the due time, read off the queue (slots.ts).
// That time is a guess until the doer gives their own (#3340): a `due` from
// the doer is their estimate and is taken as it is. One they say comes from
// the requester's words or an outside fact (dueSource) is checked against
// the queue: it fits, or the answer is the earliest time and what would
// have to move.
//
// Three modes (requests.dueTimes.mode):
//   off      nothing changes (the default)
//   shadow   nothing changes for the agent: the same reply as off, and
//            nothing written but the due_slots row with the time the
//            daemon would have given next to the time the agent wrote.
//            Fields the agent got wrong are noted there, never refused.
//   on       a call without `due` gets the computed time, unless the doer
//            already set one; a requester's time that does not fit is
//            answered at once, and nothing is accepted until they choose;
//            work that goes ahead moves the daemon's due times behind it,
//            and each requester is told once
//
// Without an estimate from the agent, the minutes are those of its finished
// work with the same labels (#3342): the work itself for its lane, and the
// time from the ask to done for the due time. An agent with
// `maxOpenPromises` open promises that have a due time gets no more slots:
// the next one is queued, with no due time, until one is free (replan.ts).
//
// Critical is the owner's word (#1919): it goes ahead of every agent's
// queue and moves their due times, so an agent may not give it to its own
// work. It is kept only on an accept of a request the owner made (the
// caller says so with `ownerSourced`). Otherwise shadow counts it as high
// and notes that on the slot row; on refuses it.

export const DUE_TIME_MODES = ["off", "shadow", "on"] as const
export type DueTimeMode = (typeof DUE_TIME_MODES)[number]

export interface DueTimeSettings {
  mode: DueTimeMode
  /** Items the node runs at once. 0: the admission queue's maxSessions,
   *  else 2. */
  capacity: number
  /** Minutes counted for work with no estimate and no finished work like it. */
  defaultEstimateMinutes: number
  /** Days of closed rows the correction factor is read from. */
  factorDays: number
  /** Fewer closed rows than this: the factor is 1. */
  factorMinRows: number
  /** No open item without a due time: a promise or an accept
   *  with no `due`, on an item that has none, gets the daemon's time even
   *  in shadow; with no estimate and no usual length it is refused, never
   *  given the default minutes. The requests check also asks each open
   *  item with no due time, once, for its own (sweep.ts). */
  fillMissing: boolean
  /** Open promises with a due time one agent may have (#3342); the next
   *  one is queued without a slot. 0 or unset: no cap. */
  maxOpenPromises?: number
  /** The part of an hour kept free for the owner's asks (busy.ts), 0 to
   *  0.8. Unset: none. */
  ownerBuffer?: number
}

export const DEFAULT_DUE_TIME_SETTINGS: DueTimeSettings = { mode: "off", capacity: 0, defaultEstimateMinutes: 30, factorDays: 30, factorMinRows: 3, fillMissing: false }

export const dueTimeSettingsOf = (s: { dueTimes?: Partial<DueTimeSettings> } | undefined): DueTimeSettings => ({ ...DEFAULT_DUE_TIME_SETTINGS, ...s?.dueTimes })

/** The node's capacity: the setting, else the admission cap, else 2. */
export function capacityOf(settings: DueTimeSettings, admissionMaxSessions?: number): number {
  if (settings.capacity > 0) return settings.capacity
  if (admissionMaxSessions && admissionMaxSessions > 0) return admissionMaxSessions
  return 2
}

export interface DueTimesCtx {
  settings: DueTimeSettings
  slots: SlotStore
  capacity: number
  /** An open row untouched this long, with no wake ahead, is not queued. */
  staleAfterMs: number
  /** Items one agent runs at once (its maxConcurrent). */
  lanes: (agentId: string) => number
  factor: (agentId: string) => AgentFactor
  /** What finished work with the same labels took (#3342). */
  history: (ask: DueAsk, now: number) => LabelEstimate | null
  /** The part of an hour the agent has for queued work (#3342). */
  share?: (agentId: string, at: number) => number
  /** Tells whoever waits on a request that its due time moved. */
  tell?: (requester: string, text: string, requestId: string) => void
  log?: (msg: string) => void
}

/** The context the daemon passes, read from its database. An agent's
 *  past rows are read once and kept for a minute: its factor comes
 *  from that one bounded read. Pass `estimates`
 *  from something that outlives the call, or the minute starts over with
 *  every context (#1920). */
export function dueTimesCtx(
  db: Database.Database,
  settings: DueTimeSettings,
  deps: {
    capacity: number; lanes: (agentId: string) => number; tell?: DueTimesCtx["tell"]; log?: (msg: string) => void; now?: () => number
    /** requests.staleAfterHours; unset, 24. */
    staleAfterHours?: number
    /** Rows kept between calls; unset, kept for this context only. */
    estimates?: EstimateCache
  },
  slots: SlotStore = new SlotStore(db),
): DueTimesCtx {
  const opts = () => ({ now: deps.now?.() ?? Date.now(), days: settings.factorDays, minRows: settings.factorMinRows })
  const estimates = deps.estimates ?? new EstimateCache()
  const rowsOf = (agentId: string): EstimateRow[] => estimates.rows(db, { ...opts(), agentId })
  return {
    settings, slots, capacity: deps.capacity, lanes: deps.lanes, tell: deps.tell, log: deps.log,
    staleAfterMs: (deps.staleAfterHours ?? 24) * 60 * 60_000,
    factor: (agentId) => factorOf(agentId, rowsOf(agentId), opts()),
    history: (ask, now) => historyFor(db, ask, now),
    ...(settings.ownerBuffer ? { share: (agentId: string, at: number) => shareAt(busyHoursOf(db, agentId, opts().now), settings.ownerBuffer!, at) } : {}),
  }
}

/** The estimate for an ask: of the request it is about, else of its words. */
function historyFor(db: Database.Database, ask: DueAsk, now: number): LabelEstimate | null {
  const r = ask.requestId
    ? db.prepare("SELECT text, channel, chat_id, home_link FROM requests WHERE id = ?").get(ask.requestId) as { text: string; channel: string; chat_id: string; home_link: string | null } | undefined
    : undefined
  return estimateForAsk(db, {
    agentId: ask.agentId, text: r?.text ?? ask.text ?? ask.words, work: ask.work, requester: ask.requester,
    channel: r?.channel ?? ask.channel ?? "", chatId: r?.chat_id ?? ask.chatId ?? "", homeLink: r?.home_link ?? null,
  }, now)
}

/** How the queue is placed at `now`, each agent's settings read once. */
export function slotOptions(ctx: DueTimesCtx, now: number): SlotOptions {
  const once = <T>(read: (agentId: string) => T) => {
    const seen = new Map<string, T>()
    return (a: string): T => seen.get(a) ?? (seen.set(a, read(a)), seen.get(a)!)
  }
  return {
    now, capacity: ctx.capacity,
    lanes: once((a) => ctx.lanes(a)),
    factor: once((a) => ctx.factor(a).factor),
    defaultMinutes: () => ctx.settings.defaultEstimateMinutes,
    ...(ctx.share ? { share: ctx.share } : {}),
  }
}

// ── The call's fields ─────────────────────────────────────────────────────

export interface DueFields {
  priority: Priority
  source: { kind: "requester" | "fact"; text: string } | null
  makeRoom: boolean
}

const SOURCE_TEXT_MAX = 500

/** `priority`, `dueSource` and `makeRoom` of promise and accept, read
 *  leniently: what is wrong is left at its default and named in
 *  `problems` (shadow records them; on refuses the first). */
export function readDueFields(input: Record<string, unknown>): { fields: DueFields; problems: string[] } {
  const problems: string[] = []
  let p = typeof input.priority === "string" ? input.priority.trim().toLowerCase() : ""
  if (input.priority !== undefined && input.priority !== null && typeof input.priority !== "string") p = "?"
  if (p && !(PRIORITIES as readonly string[]).includes(p)) {
    problems.push(`priority must be one of ${PRIORITIES.join(", ")}`)
    p = ""
  }
  let source: DueFields["source"] = null
  const raw = input.dueSource
  if (raw !== undefined && raw !== null && raw !== "") {
    const obj = typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    const kind = String(obj.kind ?? "").trim().toLowerCase()
    const text = String(obj.text ?? "").trim()
    if (kind !== "requester" && kind !== "fact") problems.push('dueSource.kind must be "requester" (the words of the one who asked) or "fact" (a posting slot, a meeting)')
    else if (!text) problems.push("dueSource.text is required: the requester's words, or the fact that sets the time")
    else source = { kind, text: text.slice(0, SOURCE_TEXT_MAX) }
  }
  let makeRoom = false
  if (input.makeRoom !== undefined && input.makeRoom !== null && typeof input.makeRoom !== "boolean") problems.push("makeRoom must be true or false")
  else makeRoom = input.makeRoom === true
  return { fields: { priority: (p || "normal") as Priority, source, makeRoom }, problems }
}

/** The same, strictly: the first problem, or the fields. */
export function parseDueFields(input: Record<string, unknown>): DueFields | string {
  const r = readDueFields(input)
  return r.problems.length ? r.problems[0] : r.fields
}

export const ESTIMATE_TOO_LONG = `estimateMinutes must be at most ${MAX_ESTIMATE_MINUTES} (a week): split longer work into steps`

// ── Deciding ──────────────────────────────────────────────────────────────

export interface DueAsk {
  agentId: string
  /** The request it is about; null for a promise not opened yet. */
  requestId: string | null
  estimateMinutes: number | null
  work: string | null
  /** The due time the call wrote, if any. */
  due: number | null
  /** The due time the item already has, if any. */
  keptDue?: number | null
  /** That time is the doer's own (#3340): it stands. */
  keptOwn?: boolean
  fields: DueFields
  requester: string | null
  words: string
  /** The whole ask and its chat, for its labels (#3342). Read from the
   *  request itself when there is one. */
  text?: string
  channel?: string
  chatId?: string
  /** A promise of the agent: its cap counts it (#3342). */
  promise?: boolean
  /** When the work came in; unset, now. */
  createdAt?: number
  /** What was wrong with the call's fields, in shadow: noted, not refused. */
  problems?: string[]
  /** The work is a request the owner made, in their own words (#1919):
   *  only then may it be critical. Unset: not the owner's. */
  ownerSourced?: boolean
}

/** What the daemon gave, in the reply to the agent. */
export interface DueGiven {
  /** Null while it is queued without a slot. */
  at: string | null
  dueAt: number | null
  source: DueSource
  inputs: SlotInputs
  /** Other work whose due time moved because this went ahead. */
  moved: number
  /** That work, and from when to when (#3342). */
  moves?: Move[]
  /** No slot yet: the agent is at its cap on open promises (#3342). */
  queued?: { open: number; cap: number }
}

export type DuePlan =
  /** Go on as before. `finish` records the shadow row once the id is known. */
  | { kind: "pass"; finish: (requestId: string, now: number) => void }
  /** `binding`: refused in shadow too, not only noted. */
  | { kind: "refuse"; status: number; body: Record<string, unknown>; binding?: boolean }
  /** Go on with this due time; `source` "daemon": the daemon wrote it, a
   *  guess until the doer gives one. `finish` keeps the slot and moves others. */
  | { kind: "set"; dueAt: number; source: DueSource; finish: (requestId: string, now: number) => DueGiven }
  /** Go on with no due time: the agent is at its cap on open promises
   *  (#3342). The daemon gives one when a slot is free. */
  | { kind: "queued"; finish: (requestId: string, now: number) => DueGiven }

const NOTHING = { kind: "pass", finish: () => {} } as const

/** fillMissing refuses work with no due time, no estimate and no
 *  finished work like it: the default minutes say nothing about this work. */
export const NO_ESTIMATE_REFUSAL =
  "Not recorded: no due time and no estimate. Send due, the time you will have it done. " +
  "If you cannot tell yet, send estimateMinutes (and work): the daemon then writes a guess from your queue until you set your own time."

/** On refuses an agent's own critical (#1919). */
export const CRITICAL_OWNER_ONLY =
  "Not recorded: priority critical is only for the owner's requests (it moves every other agent's due times). " +
  'Use priority "high" for urgent work of your own. If the owner asked for it, accept their request with its id.'

/** The note on a shadow row whose critical was lowered (#1919). */
export const CRITICAL_LOWERED = "critical asked, lowered to high: not the owner's request"

export function planDue(ctx: DueTimesCtx | undefined, ask: DueAsk, now: number): DuePlan {
  if (!ctx || ctx.settings.mode === "off") return NOTHING
  const mode = ctx.settings.mode
  // The doer's own time stands (#3340): a call that gives none keeps it.
  if (mode === "on" && ask.due === null && ask.keptDue != null && ask.keptOwn) ask = { ...ask, due: ask.keptDue }
  // Critical is the owner's word (#1919).
  const lowered = ask.fields.priority === "critical" && !ask.ownerSourced
  if (lowered && mode === "on") return { kind: "refuse", status: 403, body: { error: CRITICAL_OWNER_ONLY, priorityRefused: "critical" } }
  if (lowered) ask = { ...ask, fields: { ...ask.fields, priority: "high" } }
  // Notices held back by the hour window, now due (on only).
  if (mode === "on") flushNotices(ctx, now)
  // Where the estimate comes from: the agent's, else what its finished
  // work with the same labels took (#3342), else the default.
  let estimate = ask.estimateMinutes
  let from: SlotInputs["estimateFrom"] = "given"
  let like: LabelEstimate | null = null
  if (estimate === null || estimate <= 0) {
    like = ctx.history(ask, now)
    if (like) { estimate = Math.max(1, Math.round(like.active.p50)); from = "history" } else { estimate = ctx.settings.defaultEstimateMinutes; from = "default" }
  }
  const opts = slotOptions(ctx, now)
  const id = ask.requestId ?? "(new)"
  const queue = ctx.slots.queue({ now, staleAfterMs: ctx.staleAfterMs }).filter((q) => q.id !== id)
  const job: QueueItem = {
    id, agentId: ask.agentId, priority: ask.fields.priority, ahead: false, estimateMinutes: estimate,
    // New work queues behind what came in up to now, same priority.
    createdAt: ask.createdAt ?? now + 1, dueAt: null, requester: ask.requester, source: "daemon", words: ask.words.slice(0, 80),
    ...(like ? { measured: true, elapsedMinutes: Math.round(like.elapsed.p90) } : {}),
  }
  const computed = place(queue, job, opts, from)
  const source: DueSource = ask.due === null ? "daemon" : ask.fields.source?.kind ?? "agent"
  const fitted = ask.due !== null && ask.fields.source ? fit(queue, job, ask.due, opts, from) : null
  // A time the doer gives with no source is their own estimate: it is taken
  // as it is (#3340). Only one they say comes from outside is checked.
  const refusal = fitted && !fitted.fits && !(ask.fields.makeRoom && fitted.withRoom.meets) ? "does not fit"
    : ask.problems?.length ? `invalid: ${ask.problems.join("; ")}`.slice(0, 300) : null
  // A lowered critical (shadow only) is noted after any other refusal.
  const wouldRefuse = [refusal, lowered ? CRITICAL_LOWERED : null].filter(Boolean).join("; ") || null

  const row = (requestId: string, given: number | null, ahead: boolean, inputs: SlotInputs, cappedAt: number | null = null) => ({
    requestId, agentId: ask.agentId, priority: ask.fields.priority, ahead, source, sourceText: ask.fields.source?.text ?? null,
    mode, computedDue: computed.dueAt, agentDue: ask.due, givenDue: given, wouldRefuse, cappedAt,
    inputs: like ? { ...inputs, like: combinationInWords(like.on), sample: like.sample } : inputs,
  })

  // No open item without a due time: an item with none, and
  // no due in the call, gets the daemon's time, in shadow too; never one
  // made of the default minutes.
  const filling = ctx.settings.fillMissing && ask.due === null && ask.keptDue == null
  if (filling && from === "default") {
    return { kind: "refuse", status: 400, body: { error: NO_ESTIMATE_REFUSAL, estimateRequired: true }, binding: true }
  }
  if (mode === "shadow" && filling) {
    return {
      kind: "set",
      dueAt: computed.dueAt,
      source,
      finish: (requestId, at) => {
        const kept = row(requestId, computed.dueAt, false, computed.inputs)
        ctx.slots.put(kept, at)
        ctx.log?.(`[due-times] shadow ${requestId} @${ask.agentId}: no due written, given ${utc(computed.dueAt)} (fillMissing)`)
        return { at: isoOf(computed.dueAt), dueAt: computed.dueAt, source, inputs: kept.inputs, moved: 0 }
      },
    }
  }

  if (mode === "shadow") {
    return {
      kind: "pass",
      finish: (requestId, at) => {
        try {
          ctx.slots.put(row(requestId, ask.due, false, computed.inputs), at)
          const diff = ask.due === null ? "no due written" : `${Math.round((ask.due - computed.dueAt) / 60_000)} min from it`
          ctx.log?.(`[due-times] shadow ${requestId} @${ask.agentId}: would give ${utc(computed.dueAt)} (${diff}${wouldRefuse ? `; would refuse: ${wouldRefuse}` : ""})`)
        } catch (e: any) {
          ctx.log?.(`[due-times] ${requestId}: shadow row not written: ${e?.message ?? e}`)
        }
      },
    }
  }

  // on
  if (ask.problems?.length) return { kind: "refuse", status: 400, body: { error: ask.problems[0] } }
  if (fitted && !fitted.fits && refusal) return { kind: "refuse", status: 409, body: doesNotFit(ask.due!, fitted.earliest, fitted.withRoom) }

  // At its cap, a promise gets no slot (#3342). A time the requester or a
  // fact sets is not the agent's to hold back.
  const cap = ctx.settings.maxOpenPromises ?? 0
  if (cap > 0 && ask.promise && !fitted && ask.keptDue == null) {
    const open = ctx.slots.openDated(ask.agentId, ask.requestId)
    if (open >= cap) {
      return {
        kind: "queued",
        finish: (requestId, at) => {
          const r = row(requestId, null, false, computed.inputs, at)
          ctx.slots.put(r, at)
          ctx.log?.(`[due-times] ${requestId} @${ask.agentId}: queued without a slot, ${open} open promises of ${cap}`)
          return { at: null, dueAt: null, source, inputs: r.inputs, moved: 0, queued: { open, cap } }
        },
      }
    }
  }

  const ahead = !!fitted && !fitted.fits
  const answer: SlotAnswer = !fitted ? computed : fitted.fits ? fitted.answer : fitted.withRoom.answer
  const dueAt = ask.due ?? computed.dueAt
  return {
    kind: "set",
    dueAt,
    source,
    finish: (requestId, at) => {
      const placed: QueueItem = { ...job, id: requestId, ahead }
      const moves = movesBy(queue, placed, opts)
      const kept = row(requestId, dueAt, ahead, answer.inputs)
      ctx.slots.put(kept, at)
      for (const m of moves) {
        ctx.slots.moveDue(m.id, m.from, m.to, at)
        // One notice per request per hour: a later move in the hour is
        // told with the next notice, from the oldest time.
        const note = m.requester ? ctx.slots.noteMove(m.id, m.from, at) : { tell: false, from: m.from }
        if (m.requester && note.tell) ctx.tell?.(m.requester, moveText({ ...m, from: note.from }, ask, requestId), m.id)
        ctx.log?.(`[due-times] ${m.id}: moved from ${utc(m.from)} to ${utc(m.to)}: ${requestId} went ahead${m.requester ? (note.tell ? `; ${m.requester} told` : `; ${m.requester} told within the hour`) : ""}`)
      }
      return { at: isoOf(dueAt), dueAt, source, inputs: kept.inputs, moved: moves.length, ...(moves.length ? { moves } : {}) }
    },
  }
}

const iso = (a: SlotAnswer) => isoOf(a.dueAt)

/** Tells the requesters of moves held back by the hour window. */
function flushNotices(ctx: DueTimesCtx, now: number): void {
  try {
    for (const n of ctx.slots.dueNotices(now)) {
      if (!n.requester) continue
      ctx.tell?.(n.requester, `Due time moved: "${n.words}" (${n.requestId}) is now due ${utc(n.to)}, not ${utc(n.from)}. Reason: other work went ahead of it in the queue.`, n.requestId)
    }
  } catch (e: any) {
    ctx.log?.(`[due-times] held notices not sent: ${e?.message ?? e}`)
  }
}

/** The answer to a requester's time the queue cannot hold (point 3a). */
function doesNotFit(requested: number, earliest: SlotAnswer, withRoom: { answer: SlotAnswer; moves: Move[]; meets: boolean }): Record<string, unknown> {
  const room = withRoom.moves.length
    ? `To meet ${utc(withRoom.meets ? requested : withRoom.answer.dueAt)}, ${describeMoves(withRoom.moves)}.`
    : ""
  const choice = withRoom.meets
    ? `Ask the requester which they want: move that work (send again with makeRoom: true), or take ${utc(earliest.dueAt)} (send due ${iso(earliest)} with the same dueSource).`
    : `Even with room made it ends ${utc(withRoom.answer.dueAt)}. Ask the requester to take ${utc(earliest.dueAt)}, or ${utc(withRoom.answer.dueAt)} with makeRoom: true.`
  return {
    error: `Not accepted: ${utc(requested)} does not fit the queue. The earliest with nothing moved is ${utc(earliest.dueAt)}. ${room} ${choice} Nothing is recorded until they choose.`.replace(/\s+/g, " ").trim(),
    fits: false,
    requested: isoOf(requested),
    earliest: iso(earliest),
    withRoom: { dueAt: iso(withRoom.answer), meets: withRoom.meets, moves: withRoom.moves.map((m) => ({ id: m.id, agentId: m.agentId, from: isoOf(m.from), to: isoOf(m.to) })) },
    inputs: earliest.inputs,
  }
}

/** The one message a requester gets when their work moves (point 4). */
export function moveText(m: Move, ask: Pick<DueAsk, "words" | "fields" | "agentId">, requestId: string): string {
  return `Due time moved: "${m.words}" (${m.id}) is now due ${utc(m.to)}, not ${utc(m.from)}. ` +
    `Reason: "${ask.words.slice(0, 80)}" (${requestId}, ${ask.fields.priority}, @${ask.agentId}) went ahead of it in the queue.`
}

/** Moves named one by one in a reply; the rest are counted. */
const MOVES_NAMED = 5

/** What an estimate was read from, in words. */
function estimateFromWords(i: SlotInputs): string {
  const min = `${Math.round(i.estimateMinutes)} min`
  if (i.estimateFrom === "default") return `no estimate yet: counted as ${min}`
  if (i.estimateFrom === "history") return `estimate ${min} of work (from ${i.sample} finished jobs: ${i.like})`
  return `estimate ${min} (given) × correction ${i.factor}`
}

/** One line for the agent's reply. */
export function describeDue(d: DueGiven): string {
  const i = d.inputs
  if (d.queued || d.dueAt === null) {
    return `Queued, with no due time yet: you have ${d.queued?.open ?? "too many"} open promises with a due time and the limit is ${d.queued?.cap ?? "reached"}. ` +
      "It gets one when an open promise is closed, and you and the requester are told then. Do not name a time to the requester; say it is queued."
  }
  const named = (d.moves ?? []).slice(0, MOVES_NAMED)
  const rest = d.moved - named.length
  const from = d.source === "daemon" ? "A guess by the daemon, until you set your own time (accept with due)"
    : d.source === "agent" ? "Your due time" : `Due time from the ${d.source === "fact" ? "outside fact" : "requester"}, checked against the queue`
  return `${from}: ${utc(d.dueAt)}. From: ${i.queueLength} job(s) of yours ahead (${i.queueMinutes} min), priority ${i.priority}, ` +
    `${estimateFromWords(i)}, ${i.capacity} run(s) at once on this node.` +
    (d.moved ? ` ${d.moved} other job(s) moved later; their requesters were told${named.length ? `: ${describeMoves(named)}${rest > 0 ? `; and ${rest} more` : ""}` : ""}.` : "")
}
