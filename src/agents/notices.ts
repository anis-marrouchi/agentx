import { randomBytes } from "crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { dirname } from "path"

/**
 * Notices: things an agent should know that do not need a run of their own.
 *
 * A watch script that tells the COO "the Mac has been on battery for 30
 * minutes" started a full COO run each time, and the COO answered "noted,
 * nothing to do". A message sent with `notice: true` to /send/agent is
 * kept instead, and goes at the head of the agent's next run that is not
 * a person's chat. If no such run comes within `maxHoldMs`, the notices
 * waiting for that agent go as one run of their own, so none is lost to
 * a quiet agent.
 *
 * With a file, the notices are written to it whenever they change (added
 * or taken, never on a timer) and read back at start, so a daemon restart
 * keeps the ones not yet delivered (#2121). The hold still counts from the
 * original send. Older than `maxAgeMs` at start, a notice is dropped: it
 * is for information and stale after a long outage. Delivery is at most
 * once: `take()` writes the file before the run starts, so a notice taken
 * by a run that then fails or is cut off by a crash is not sent again.
 */

export const NOTICE_HOLD_MS = 60 * 60_000
/** Notices older than this at start are dropped (#2121). */
export const NOTICE_MAX_AGE_MS = 24 * 60 * 60_000
/** Notices kept per agent; the oldest go first when it is full. */
export const MAX_NOTICES = 20
const NOTICE_CLIP = 1000
const NOTICE_CLIP_MAX = 3000
export const NOTICE_MARKER = "[agentx:notices"

export interface Notice {
  id: string; from: string; text: string; at: number
  /** One piece of work (#2891): a notice added with the same key replaces
   *  this one and keeps its time, so a repeat does not stack or reset the
   *  hold. */
  key?: string
  /** Work held for the next run rather than news (#2891): listed first,
   *  under its own heading, and never pushed out by plain notices. */
  act?: boolean
  /** Listed first among the held work: a failed or blocked answer. */
  first?: boolean
  /** Waits for a run that starts for another reason: never makes the
   *  hourly sweep start one (#3706). */
  quiet?: boolean
}

export interface AddOptions {
  key?: string
  act?: boolean
  first?: boolean
  quiet?: boolean
  /** Characters kept; default 1000, at most 3000. */
  max?: number
}

export interface AgentNoticesOptions {
  now?: () => number
  maxHoldMs?: number
  maxAgeMs?: number
  /** Where notices are kept across a restart; none keeps them in memory only. */
  file?: string
  log?: (msg: string) => void
}

export class AgentNotices {
  private byAgent = new Map<string, Notice[]>()
  /** Is this notice out of date at delivery (#2891)? Out of date ones are
   *  dropped by take(). */
  private stale: ((agentId: string, n: Notice) => boolean) | null = null

  constructor(private readonly opts: AgentNoticesOptions = {}) {
    if (opts.file) this.load(opts.file)
  }

  private now(): number { return this.opts.now?.() ?? Date.now() }
  private log(msg: string): void { this.opts.log?.(msg) }

  add(agentId: string, from: string, text: string, opts: AddOptions = {}): number {
    const list = this.byAgent.get(agentId) ?? []
    const max = Math.min(Math.max(opts.max ?? NOTICE_CLIP, 100), NOTICE_CLIP_MAX)
    const body = text.length > max ? text.slice(0, max - 1) + "…" : text
    const same = opts.key ? list.findIndex((n) => n.key === opts.key) : -1
    const extra = { ...(opts.key ? { key: opts.key } : {}), ...(opts.act ? { act: true } : {}), ...(opts.first ? { first: true } : {}), ...(opts.quiet ? { quiet: true } : {}) }
    if (same >= 0) list[same] = { ...list[same], from, text: body, ...extra }
    else list.push({ id: randomBytes(6).toString("hex"), from, text: body, at: this.now(), ...extra })
    trim(list)
    this.byAgent.set(agentId, list)
    this.save()
    return list.length
  }

  /** Set the check that drops a notice out of date at delivery (#2891). */
  setStale(fn: ((agentId: string, n: Notice) => boolean) | null): void {
    this.stale = fn
  }

  /** Is a notice under `key` waiting for the agent? */
  has(agentId: string, key: string): boolean {
    return !!this.byAgent.get(agentId)?.some((n) => n.key === key)
  }

  /** Is held work (an act notice) waiting for the agent? */
  hasWork(agentId: string): boolean {
    return !!this.byAgent.get(agentId)?.some((n) => n.act)
  }

  count(agentId: string): number {
    return this.byAgent.get(agentId)?.length ?? 0
  }

  get size(): number {
    let n = 0
    for (const l of this.byAgent.values()) n += l.length
    return n
  }

  /** Remove and return the agent's notices, as the text to put before a
   *  run's message, or "" when there are none. Saved before it returns. */
  take(agentId: string): string {
    const list = this.takeList(agentId)
    return list.length ? formatNotices(list, this.now()) : ""
  }

  /** Give back notices whose run never started (#3288), ahead of newer
   *  ones and with their own times. One replaced under its key since then
   *  stays as it is; over the limit the oldest go, as in add(). */
  giveBack(agentId: string, notices: Notice[]): void {
    const newer = this.byAgent.get(agentId) ?? []
    const list = [...notices.filter((n) => !newer.some((m) => m.id === n.id || (n.key && m.key === n.key))), ...newer]
    if (!list.length) return
    trim(list)
    this.byAgent.set(agentId, list)
    this.save()
  }

  /** take(), as the notices themselves. */
  takeList(agentId: string): Notice[] {
    const all = this.byAgent.get(agentId)
    if (!all?.length) return []
    this.byAgent.delete(agentId)
    this.save()
    const list = all.filter((n) => !this.isStale(agentId, n))
    if (list.length < all.length) this.log(`[notices] ${agentId}: dropped ${all.length - list.length} notice(s) out of date`)
    return list
  }

  private isStale(agentId: string, n: Notice): boolean {
    if (!this.stale) return false
    try {
      return this.stale(agentId, n)
    } catch (e: any) {
      this.log(`[notices] staleness check failed (${e?.message ?? e}); kept`)
      return false
    }
  }

  /** Drop what waits for an agent no longer in the config; the count dropped. */
  drop(agentId: string): number {
    const n = this.count(agentId)
    if (!this.byAgent.delete(agentId)) return 0
    this.save()
    return n
  }

  /** Agents whose oldest notice, quiet ones aside, has waited longer than
   *  maxHoldMs. */
  overdue(): string[] {
    const limit = this.opts.maxHoldMs ?? NOTICE_HOLD_MS
    const out: string[] = []
    for (const [agentId, list] of this.byAgent) {
      const oldest = list.find((n) => !n.quiet)
      if (oldest && this.now() - oldest.at >= limit) out.push(agentId)
    }
    return out
  }

  private load(file: string): void {
    if (!existsSync(file)) return
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(file, "utf-8"))
    } catch (e: any) {
      this.log(`[notices] couldn't read notices from ${file} (${e?.message ?? e}); starting empty`)
      return
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      this.log(`[notices] ${file} is not a notices file; starting empty`)
      return
    }
    const maxAge = this.opts.maxAgeMs ?? NOTICE_MAX_AGE_MS
    const seen = new Set<string>()
    let kept = 0, stale = 0, bad = 0
    for (const [agentId, list] of Object.entries(raw as Record<string, unknown>)) {
      const ok: Notice[] = []
      for (const n of Array.isArray(list) ? list : []) {
        if (!n || typeof n.id !== "string" || typeof n.from !== "string" || typeof n.text !== "string" || typeof n.at !== "number") { bad++; continue }
        if (seen.has(n.id)) { bad++; continue }
        seen.add(n.id)
        if (this.now() - n.at > maxAge) { stale++; continue }
        ok.push({ id: n.id, from: n.from, text: n.text, at: n.at, ...(typeof n.key === "string" ? { key: n.key } : {}), ...(n.act === true ? { act: true } : {}), ...(n.first === true ? { first: true } : {}), ...(n.quiet === true ? { quiet: true } : {}) })
      }
      ok.sort((a, b) => a.at - b.at)
      while (ok.length > MAX_NOTICES) ok.shift()
      if (ok.length) this.byAgent.set(agentId, ok)
      kept += ok.length
    }
    if (kept) this.log(`[notices] ${kept} notice(s) kept from before the restart`)
    if (stale) this.log(`[notices] dropped ${stale} notice(s) older than ${Math.round(maxAge / 3_600_000)} h`)
    if (bad) this.log(`[notices] dropped ${bad} unreadable or repeated notice(s) from ${file}`)
    if (stale || bad) this.save()
  }

  /** Write the whole set: a temp file renamed over the old one. */
  private save(): void {
    const file = this.opts.file
    if (!file) return
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.byAgent)))
      renameSync(tmp, file)
    } catch (e: any) {
      this.log(`[notices] couldn't save notices to ${file} (${e?.message ?? e})`)
    }
  }
}

/** Full: the oldest plain notice goes first; held work only when all is work. */
function trim(list: Notice[]): void {
  while (list.length > MAX_NOTICES) {
    const plain = list.findIndex((n) => !n.act)
    list.splice(plain >= 0 ? plain : 0, 1)
  }
}

export function formatNotices(list: Notice[], now: number): string {
  const line = (n: Notice) => {
    const mins = Math.max(0, Math.round((now - n.at) / 60_000))
    return `- ${mins === 0 ? "just now" : `${mins} min ago`}, from ${n.from}: ${n.text.replace(/\s*\n\s*/g, " ")}`
  }
  const work = [...list.filter((n) => n.act && n.first), ...list.filter((n) => n.act && !n.first)]
  const news = list.filter((n) => !n.act)
  const out = [`${NOTICE_MARKER} count=${list.length}]`]
  // Held work (#2891): it was batched into this run instead of a run each.
  if (work.length) {
    out.push(
      `Work held for this run (${work.length}), instead of a run each. Handle each one now: check its request first, as it may have moved, then report it with agentx_request or agentx_job_state.`,
      ...work.map(line),
    )
  }
  if (news.length) {
    if (work.length) out.push("")
    out.push("For your information; these did not need a run of their own. Act on one only if it changes your work.", ...news.map(line))
  }
  out.push("", "")
  return out.join("\n")
}

/** An agent with no run in this long keeps its overdue notices for its next
 *  wake instead of getting a run of its own (#3483). */
export const NOTICE_IDLE_DAYS = 7
export const NOTICE_IDLE_MS = NOTICE_IDLE_DAYS * 24 * 60 * 60_000

/** May the sweep start a run for this agent now? "idle": no known
 *  run (in memory or in stored run history) or none in NOTICE_IDLE_MS; "tick": one run was already started this
 *  sweep tick. null: go ahead. */
export function sweepSkip(lastActiveAt: number | undefined, now: number, startedThisTick: number): "idle" | "tick" | null {
  if (lastActiveAt === undefined || now - lastActiveAt > NOTICE_IDLE_MS) return "idle"
  if (startedThisTick >= 1) return "tick"
  return null
}

/** Counts the agents one sender sent notices to within a window (#3483). */
export const NOTICE_FANOUT_WINDOW_MS = 10 * 60_000
export const NOTICE_FANOUT_WARN = 5
export class NoticeFanout {
  private sends = new Map<string, Array<{ at: number; to: string }>>()
  /** Record one notice from `sender` to `to`; returns how many different
   *  agents it sent to within the window. */
  count(sender: string, to: string, now: number): number {
    const list = (this.sends.get(sender) ?? []).filter((s) => now - s.at < NOTICE_FANOUT_WINDOW_MS)
    list.push({ at: now, to })
    this.sends.set(sender, list)
    return new Set(list.map((s) => s.to)).size
  }
}
