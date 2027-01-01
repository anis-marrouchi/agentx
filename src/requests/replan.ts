import { setDueTime } from "./promise"
import { DUE_BY_DAEMON } from "./due-record"
import { slotOptions, type DueTimesCtx } from "./due-times"
import { MOVE_THRESHOLD_MINUTES, place, schedule, utc, type QueueItem } from "./slots"
import type { CappedItem } from "./slot-store"
import type { RequestStore } from "./store"

// --- The queue planned again (#3342) ---
//
// Two things change a queue with nobody asking for a slot. Work runs past
// its due time: what stands behind it in the same agent's queue ends later,
// and each requester is told once, with the work that is late by name. And
// a promise closes while others wait under the agent's cap: the oldest of
// them gets its slot, and the requester and the agent are told.
//
// Both run in the requests check, and only where the daemon gives the due
// times (mode "on").

const MIN = 60_000

/** Work past its due time moves the daemon's due times behind it, once per
 *  missed time. A time the doer gave stands (#3340). */
export function replanSlips(ctx: DueTimesCtx, now: number): number {
  if (ctx.settings.mode !== "on") return 0
  const queue = ctx.slots.queue({ now, staleAfterMs: ctx.staleAfterMs })
  const late = new Map<string, QueueItem>()
  for (const q of ctx.slots.newSlips(queue, now)) if (!late.has(q.agentId)) late.set(q.agentId, q)
  if (!late.size) return 0
  const plan = schedule(queue, slotOptions(ctx, now))
  let moved = 0
  for (const q of queue) {
    const slip = late.get(q.agentId)
    if (!slip || q.source !== "daemon" || q.dueAt === null || q.dueAt < now) continue
    const to = plan.get(q.id)!.endAt
    if (to - q.dueAt < MOVE_THRESHOLD_MINUTES * MIN) continue
    ctx.slots.moveDue(q.id, q.dueAt, to, now)
    moved++
    const note = q.requester ? ctx.slots.noteMove(q.id, q.dueAt, now) : { tell: false, from: q.dueAt }
    if (q.requester && note.tell) {
      ctx.tell?.(q.requester, `Due time moved: "${q.words}" (${q.id}) is now due ${utc(to)}, not ${utc(note.from)}. Reason: "${slip.words}" (${slip.id}, @${slip.agentId}) is running late ahead of it.`, q.id)
    }
    ctx.log?.(`[due-times] ${q.id}: moved from ${utc(q.dueAt)} to ${utc(to)}: ${slip.id} is late`)
  }
  return moved
}

/** Promises queued under their agent's cap get a slot as others close,
 *  oldest first. */
export function giveFreedSlots(ctx: DueTimesCtx, store: RequestStore, now: number): number {
  if (ctx.settings.mode !== "on") return 0
  const cap = ctx.settings.maxOpenPromises ?? 0
  const left = new Map<string, number>()
  let given = 0
  for (const c of ctx.slots.capped()) {
    const room = left.get(c.agentId) ?? (cap > 0 ? cap - ctx.slots.openDated(c.agentId) : Infinity)
    left.set(c.agentId, room)
    if (room <= 0) continue
    const r = store.get(c.requestId)
    // Dated since by hand: it is no longer waiting for a slot.
    const computed = placeOf(ctx, c, r?.owedTo ?? null, now)
    const own = r?.dueAt ?? (c.agentDue !== null && c.agentDue > now ? c.agentDue : null)
    const dueAt = own ?? computed.dueAt
    if (r?.dueAt == null) {
      const out = setDueTime(store, c.requestId, dueAt, own !== null ? c.agentId : DUE_BY_DAEMON, now)
      if (typeof out === "string") {
        ctx.log?.(`[due-times] ${c.requestId}: no slot given: ${out}`)
        continue
      }
    }
    ctx.slots.uncap(c.requestId, dueAt, own !== null ? "agent" : "daemon", { ...computed.inputs, like: c.inputs?.like, sample: c.inputs?.sample }, now)
    left.set(c.agentId, room - 1)
    given++
    const text = `A slot is free: "${c.words}" (${c.requestId}, @${c.agentId}), queued until now, is due ${utc(dueAt)}.`
    for (const to of new Set([r?.owedTo ?? "owner", c.agentId])) ctx.tell?.(to, text, c.requestId)
    ctx.log?.(`[due-times] ${c.requestId}: slot given, due ${utc(dueAt)}`)
  }
  return given
}

/** The slot a queued promise would get now, behind what is queued. */
function placeOf(ctx: DueTimesCtx, c: CappedItem, requester: string | null, now: number) {
  const queue = ctx.slots.queue({ now, staleAfterMs: ctx.staleAfterMs })
  const from = c.inputs?.estimateFrom ?? "default"
  return place(queue, {
    id: c.requestId, agentId: c.agentId, priority: c.inputs?.priority ?? "normal", estimateMinutes: c.inputs?.estimateMinutes ?? null,
    createdAt: now + 1, dueAt: null, requester, source: "daemon", words: c.words,
    ...(from === "history" ? { measured: true, elapsedMinutes: c.inputs?.elapsedMinutes ?? null } : {}),
  }, slotOptions(ctx, now), from)
}
