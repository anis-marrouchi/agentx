/**
 * One run at a time per agent and owner's request.
 *
 * The same go can reach an agent twice within seconds: once as another
 * agent's message, once as the request plan's step. Each lands in its own
 * chat, so two sessions of the agent did the same work side by side (two
 * servers built at the same minute). A run whose message names an owner's
 * request (`req-<ULID>`) now waits while another run of the same agent
 * holds that request, and starts with a note about what that run said.
 *
 * While it waits, the message is also handed to the run on the request
 * (its mid-turn inbox, #2891). If that run reads it, the waiter ends as
 * delivered and never starts a run of its own; if not, it runs as above.
 *
 * Person channels never wait here, and a run in the same chain of work
 * (same root) as the holder goes ahead at once: it may be the holder's own
 * hand-off coming back, and waiting would deadlock it.
 *
 * The same class keeps the home lease (#2084): one run at a time per agent
 * and named home (an issue, a merge request, a pull request). See
 * `homeWait`. Since #2150 PR D the lease is a row in `coord_leases`
 * (coord/leases.ts) when the daemon has its database: the line here says
 * who goes next, owning the row is holding the home, so a guest acting as
 * the agent and a local run share one writer per home.
 */

import { emitSignal } from "@/improve/signals"
import { normalizeHome } from "@/a2a/home"
import { ClaimTaken, type WaitReason } from "@/admission/queue"
import type { CoordLease, CoordLeaseStore } from "@/coord/leases"

const REQUEST_ID = /\breq-[0-9A-HJKMNP-TV-Z]{26}\b/
/** How long a run waits for the holder before it goes ahead anyway. */
export const LANE_WAIT_MS = 15 * 60_000
/** How long a peer's task waits for its home's lane and a slot (#2084):
 *  under mesh.sendTask's 30 min cap, so the peer reads the refusal. */
export const MESH_TASK_WAIT_MS = 20 * 60_000
/** How long a finished run's answer is handed to the next run. */
export const LANE_MEMORY_MS = 45 * 60_000
const NOTE_CLIP = 1500
export const SAME_WORK_MARKER = "[agentx:same-work"

/** Channels where a person waits on the answer: never held back. Includes
 *  the operator's own chats (dashboard, web-chat, tui, admin, test-drive)
 *  and outside visitors (guest, public-api). */
const PERSON_CHANNELS = new Set([
  "app", "telegram", "whatsapp", "voice", "slack", "discord", "email", "sms", "ntfy",
  "dashboard", "web-chat", "tui", "admin", "test-drive", "workflow-editor", "guest", "public-api",
])

export function isPersonChannel(channel: string | undefined): boolean {
  return !!channel && PERSON_CHANNELS.has(channel)
}

/** Agent work no person reads live, where held notices may ride along.
 *  An allowlist: a channel added later (a visitor's chat, a run whose
 *  output code parses) never gets another agent's notices by default. */
const NOTICE_CHANNELS = new Set(["a2a", "cron", "workflow", "reminder", "events", "business"])

export function takesNotices(channel: string | undefined): boolean {
  return !!channel && NOTICE_CHANNELS.has(channel)
}

/** A home the lease keys on (#2084): a qualified issue, pull request or
 *  merge request ref (`group/project#12`, `owner/repo#12`,
 *  `group/project!12`). A bare `#12` or `!12` names different work in
 *  every repository, and prose is no home: both give null. */
export function leaseHomeOf(home: string | undefined | null): string | null {
  if (!home) return null
  return /^[\w.-]+(?:\/[\w.-]+)+[#!]\d+$/.test(home) ? home : null
}

/** The lease home of a home as written (a link or a ref), or null. For
 *  callers outside a2a, such as workflow nodes, which may not import it. */
export function leaseHomeOfText(v: unknown): string | null {
  return leaseHomeOf(normalizeHome(v))
}

export function workKeyOf(message: string | undefined, channel: string | undefined): string | null {
  if (!message || isPersonChannel(channel)) return null
  if (message.startsWith(SAME_WORK_MARKER)) return null
  return REQUEST_ID.exec(message)?.[0] ?? null
}

export interface LaneChat { channel: string; chatId: string }
interface Holder { rootId?: string; startedAt: number; chat?: LaneChat }
interface Ended { at: number; text: string; ok: boolean }

export interface LaneEntry {
  /** Call when the run ends, with what it answered. `ran: false`: it was
   *  only queued, so there is nothing to tell the next run. */
  release(answer: { text: string; ok: boolean; ran?: boolean }): void
  /** The note to put before the run's message, or "" for none. */
  note: string
  waitedMs: number
}

/** Same-work queue (#2891): instead of only waiting for the run on the
 *  request, the waiter may hand its message to that run (mid-turn inbox). */
export interface RequestWaitOptions {
  /** The chain of work this run belongs to: it never waits on its own. */
  rootId?: string
  /** The chat this run will work in, so a later waiter can reach it. */
  chat?: LaneChat
  /** Called once, when this run has to wait, with the holder's chat. */
  onHeld?: (holder: LaneChat | undefined) => void
  /** True once the holder read the message: stop waiting, do not run. */
  delivered?: () => boolean
  /** The wait ends unread (holder done, time out, abort): take the offer
   *  back so the holder cannot read it while this runs. True when it was
   *  read in the meantime: end as delivered. */
  withdraw?: () => boolean
}

/** A run's wait for the request lane, as a claim of the admission queue
 *  (#3288). */
export interface RequestWait {
  /** Another run on the request that this one waits for; null when it may
   *  start: the lane is free, its own, or the wait limit has passed. */
  check(): WaitReason | null
  /** Takes the lane (sets `entry`). Throws ClaimTaken when the run on it
   *  read the message at the last moment: `delivered` is true then. */
  claim(): void
  /** Gives a claim back unused: another claim of the same start failed.
   *  Does nothing once kept. */
  undo(): void
  /** The run started: the lane stays its own until `entry` is released. */
  keep(): void
  /** The run on the request read this message: it is not run again. */
  delivered(): boolean
  /** Set while the run holds the lane. Its owner releases it. */
  entry?: LaneEntry
  /** The run no longer waits. True when its message was read after all. */
  leave(): boolean
}

export class WorkLanes {
  private holders = new Map<string, Holder>()
  private ended = new Map<string, Ended>()
  /** Runs sent but not started yet, by lane: they count as at work. */
  private pending = new Map<string, number>()
  /** Called when a lane or a home may be free: the queue looks again. */
  onFree: (() => void) | null = null

  constructor(private readonly opts: { now?: () => number; waitMs?: number; log?: (line: string) => void } = {}) {}

  private now(): number { return this.opts.now?.() ?? Date.now() }

  /** The wait of a run of `agentId` for the lane on `key`. It never drops
   *  the run: past the wait limit it goes ahead beside the one on it. */
  requestWait(agentId: string, key: string, opts: RequestWaitOptions = {}): RequestWait {
    const lane = `${agentId}\u0000${key}`
    const start = this.now()
    const waitMs = this.opts.waitMs ?? LANE_WAIT_MS
    let heldSince: number | null = null
    let read = false
    let withdrawn = false
    let left = false
    let kept = false
    let wentAhead = false
    let mine: Holder | null = null
    this.pending.set(lane, (this.pending.get(lane) ?? 0) + 1)
    const other = (): Holder | null => {
      const h = this.holders.get(lane)
      return h && !(opts.rootId && h.rootId === opts.rootId) ? h : null
    }
    const markRead = () => {
      if (!read) this.opts.log?.(`[${agentId}] ${key}: the run on it read this message mid-turn; not run again`)
      read = true
    }
    /** One answer per message, never two (#2891). */
    const takeBack = (): boolean => {
      if (heldSince !== null && !withdrawn) {
        withdrawn = true
        if (opts.withdraw?.()) markRead()
      }
      return read
    }
    const reason = (h: Holder | null): WaitReason => ({
      kind: "request", text: "another run is on the same request", goesAhead: true,
      ...(h?.chat ? { behind: `${h.chat.channel}:${h.chat.chatId}` } : {}),
    })
    const wait: RequestWait = {
      check: () => {
        if (wait.entry) return null
        const h = other()
        if (!h) return null
        if (heldSince === null) {
          heldSince = this.now()
          this.opts.log?.(`[${agentId}] ${key}: another run of this agent is on it; waiting for it to end`)
          emitSignal({ kind: "same_work_waited", agentId, ref: key, detail: "the same request reached this agent twice while one run was on it" })
          try { opts.onHeld?.(h.chat) } catch { /* an offer never breaks the lane */ }
        }
        return this.now() - heldSince > waitMs ? null : reason(h)
      },
      claim: () => {
        if (wait.entry) return
        const h = other()
        if (takeBack()) {
          this.onFree?.()
          throw new ClaimTaken(reason(h))
        }
        if (h && !wentAhead) {
          wentAhead = true
          // The wait ran out: two runs now do the same work (#1997).
          this.opts.log?.(`[${agentId}] ${key}: going ahead beside a run still on it (waited ${Math.round((this.now() - (heldSince ?? start)) / 1000)}s)`)
          emitSignal({ kind: "duplicate_session", agentId, ref: key, detail: `two runs on one request: the lane wait ran out after ${Math.round(waitMs / 60_000)} min` })
        }
        mine = { rootId: opts.rootId, startedAt: this.now(), ...(opts.chat ? { chat: opts.chat } : {}) }
        if (!this.holders.has(lane)) this.holders.set(lane, mine)
        const last = this.ended.get(lane)
        wait.entry = {
          note: last && this.now() - last.at <= LANE_MEMORY_MS ? sameWorkNote(key, last, this.now()) : "",
          waitedMs: this.now() - start,
          release: ({ text, ok, ran = true }) => {
            if (this.holders.get(lane) === mine) this.holders.delete(lane)
            if (ran) this.ended.set(lane, { at: this.now(), text, ok })
            this.prune()
            this.onFree?.()
          },
        }
      },
      // Wakes nobody: the lane was taken and given back in one step.
      undo: () => {
        if (kept || !wait.entry) return
        if (this.holders.get(lane) === mine) this.holders.delete(lane)
        wait.entry = undefined
      },
      keep: () => { kept = true },
      delivered: () => {
        if (!read && heldSince !== null && !withdrawn && opts.delivered?.()) markRead()
        return read
      },
      leave: () => {
        if (!left) {
          left = true
          const n = (this.pending.get(lane) ?? 1) - 1
          if (n > 0) this.pending.set(lane, n)
          else this.pending.delete(lane)
        }
        return wait.entry ? false : takeBack()
      },
    }
    return wait
  }

  /** Is a run of `agentId` on `key` now, or waiting to start? */
  held(agentId: string, key: string): boolean {
    const lane = `${agentId}\u0000${key}`
    return this.holders.has(lane) || this.pending.has(lane)
  }

  /** When a run of `agentId` on `key` was last at work (#2891): now while
   *  one is on it or waits to start, else when the last one ended (kept
   *  LANE_MEMORY_MS), else null. A run that was only queued never counts. */
  lastActivity(agentId: string, key: string): number | null {
    const lane = `${agentId}\u0000${key}`
    if (this.held(agentId, key)) return this.now()
    const last = this.ended.get(lane)
    return last && this.now() - last.at <= LANE_MEMORY_MS ? last.at : null
  }

  private prune(): void {
    const cutoff = this.now() - LANE_MEMORY_MS
    for (const [k, e] of this.ended) if (e.at < cutoff) this.ended.delete(k)
  }

  // ── Home lease (#2084) ───────────────────────────────────────────────
  // One run at a time per agent and named home. Unlike the request lane
  // above there is no same-root skip: a hand-back always waits for the
  // holder. The wait itself is a line of the admission queue (#3288): the
  // home is one of the things a run takes at admission, so who goes next,
  // the deadline and a caller that left are decided there. After a restart
  // nobody holds a home here, so parked runs of one home start over.

  private homeHolders = new Map<string, HomeHolder>()
  /** Homes just given back, until the run that held them has done its own
   *  wrap-up (a hand-off frees its session there). */
  private homeSettling = new Set<string>()
  /** Rows a run outside this process holds, found when a claim failed. Read
   *  again at most once a second, so a check stays cheap. */
  private takenRows = new Map<string, { row: CoordLease; readAt: number }>()
  private rowTimer: ReturnType<typeof setTimeout> | null = null
  private homeWaiters = new Map<string, number>()
  private homeSeq = 0
  private leases: HomeLeaseRows | null = null
  private node = "local"

  /** Keep the lease in `coord_leases` (#2150 PR D). Set once the daemon's
   *  database is open; before that (and in tests without one) the lease
   *  lives in this process only, as before. */
  setLeaseRows(rows: HomeLeaseRows | null, node: string): void {
    this.leases = rows
    this.node = node
  }

  /** Who holds `home` for `agentId`, if anyone: a run of this process, or
   *  a row in `coord_leases` (a guest acting as the agent). */
  homeHolder(agentId: string, home: string): HomeHolderInfo | null {
    const h = this.homeHolders.get(homeLane(agentId, home))
    if (h) return { holderId: h.holderId, taskId: h.taskId, startedAt: h.startedAt, kind: "local", expiresAt: null }
    let row: CoordLease | null = null
    try { row = this.leases?.holder(home, agentId, this.now()) ?? null } catch { /* the cache answers */ }
    if (!row) return null
    return {
      holderId: row.leaseId, ...(row.taskId ? { taskId: row.taskId } : {}), startedAt: row.updatedAt,
      kind: row.holderKind, expiresAt: row.expiresAt, ...(row.grantId ? { grantId: row.grantId } : {}),
    }
  }

  /** Take the row for (`home`, `agentId`) as `id`. Null: taken (or no
   *  table). Else the row's holder. A local row of this node that no run
   *  of this process holds is left over (the map is the truth for this
   *  process): it is deleted and taken. A database error never stops a
   *  run: it holds the home in this process only, as before PR D. */
  private takeRow(agentId: string, home: string, id: string): CoordLease | null {
    if (!this.leases) return null
    try {
      const claim = { home, lane: agentId, leaseId: id, holderKind: "local" as const, holderNode: this.node, expiresAt: null }
      const r = this.leases.acquire(claim, this.now())
      if (r.ok) return null
      if (r.holder.holderKind === "local" && r.holder.holderNode === this.node) {
        this.opts.log?.(`[${agentId}] ${home}: lease row ${r.holder.leaseId} had no run left in this process; freed`)
        this.leases.release(r.holder.leaseId)
        const again = this.leases.acquire(claim, this.now())
        return again.ok ? null : again.holder
      }
      return r.holder
    } catch (e: any) {
      this.opts.log?.(`[${agentId}] ${home}: lease row not written (${e?.message ?? e}); held in this process only`)
      return null
    }
  }

  /** How many runs wait for `home` of `agentId`. */
  homeWaiting(agentId: string, home: string): number {
    return this.homeWaiters.get(homeLane(agentId, home)) ?? 0
  }

  /** The row that keeps `home` from this process, when one was found. */
  private takenRow(agentId: string, home: string, lane: string): CoordLease | null {
    const seen = this.takenRows.get(lane)
    if (!seen) return null
    const now = this.now()
    if (now - seen.readAt < ROW_REREAD_MS) return seen.row
    let row: CoordLease | null = null
    try { row = this.leases?.holder(home, agentId, now) ?? null } catch { /* the claim reads it again */ }
    if (row) this.keepTakenRow(lane, row)
    else this.takenRows.delete(lane)
    return row
  }

  /** Nothing tells this process when a row from outside is freed: the
   *  queue is asked to look again a second later. */
  private keepTakenRow(lane: string, row: CoordLease): void {
    this.takenRows.set(lane, { row, readAt: this.now() })
    if (this.rowTimer) return
    this.rowTimer = setTimeout(() => { this.rowTimer = null; this.onFree?.() }, ROW_REREAD_MS)
    ;(this.rowTimer as any).unref?.()
  }

  /** A run's wait for the lease on (`agentId`, `home`), for the admission
   *  queue: `check` says who holds it, `claim` takes it in the same step as
   *  the run's slot. `onWait` is called once, when the run first finds the
   *  home held. Nothing is held until `claim`. */
  homeWait(agentId: string, home: string, opts: HomeWaitOptions = {}): HomeWait {
    const lane = homeLane(agentId, home)
    const start = this.now()
    const source = opts.source ?? "run"
    let told = false
    let counted = false
    const leave = () => {
      if (!counted) return
      counted = false
      const n = this.homeWaiting(agentId, home) - 1
      if (n > 0) this.homeWaiters.set(lane, n)
      else this.homeWaiters.delete(lane)
    }
    const held = (blocker: HomeBlocker): HomeBlocker => {
      wait.blocker = blocker
      if (told) return blocker
      told = counted = true
      this.homeWaiters.set(lane, this.homeWaiting(agentId, home) + 1)
      this.opts.log?.(`[${agentId}] joined ${blocker.name} on ${home} from ${source} (queued ${this.homeWaiting(agentId, home)})`)
      emitSignal({ kind: "same_work_joined", agentId, ref: home, detail: `${source} waited for the run on its home` })
      try { opts.onWait?.(blocker) } catch { /* visibility never breaks the lane */ }
      return blocker
    }
    const rowBlocker = (row: CoordLease): HomeBlocker => ({
      holderId: row.leaseId, ...(row.taskId ? { taskId: row.taskId } : {}), name: row.taskId ?? row.leaseId, state: rowState(row),
    })
    const wait: HomeWait = {
      home,
      check: () => {
        // A retry or a rerun of the run that holds it never waits on itself.
        if (wait.entry) return null
        const h = this.homeHolders.get(lane)
        if (h) {
          return held({
            holderId: h.holderId, ...(h.taskId ? { taskId: h.taskId } : {}), name: h.taskId ?? h.holderId,
            // Whether the run ahead was working or had not started yet (#2337).
            state: h.taskId ? "running" : "not started yet",
          })
        }
        // One tick, not a wait: nothing is told about it.
        if (this.homeSettling.has(lane)) return wait.blocker ?? { holderId: "-", name: "the run before it", state: "ending" }
        const row = this.takenRow(agentId, home, lane)
        return row ? held(rowBlocker(row)) : null
      },
      claim: () => {
        if (wait.entry) return
        const id = `lease-${(++this.homeSeq).toString(36)}`
        const row = this.takeRow(agentId, home, id)
        if (row) {
          this.keepTakenRow(lane, row)
          throw new ClaimTaken(homeWaitReason(home, held(rowBlocker(row))))
        }
        this.takenRows.delete(lane)
        leave()
        wait.entry = this.holdHome(agentId, home, id, told ? this.now() - start : 0, told)
        opts.onHold?.(wait.entry)
      },
      leave,
      refuse: () => {
        leave()
        const by = wait.blocker?.name ?? "another run"
        const waitedMs = this.now() - start
        this.opts.log?.(`[${agentId}] ${home}: still held by ${by} (${wait.blocker?.state ?? "unknown"}) after ${Math.round(waitedMs / 1000)}s; refused (home_busy), not run`)
        emitSignal({ kind: "home_busy", agentId, ref: home, detail: `${source} refused: ${by} held the home past the wait budget` })
        wait.refusal = { by, waitedMs }
        return wait.refusal
      },
    }
    return wait
  }

  private holdHome(agentId: string, home: string, id: string, waitedMs: number, told: boolean): HomeEntry {
    const lane = homeLane(agentId, home)
    const mine: HomeHolder = { holderId: id, startedAt: this.now() }
    this.homeHolders.set(lane, mine)
    const endedKey = `${lane}\u0000ended`
    const last = this.ended.get(endedKey)
    // Only a run that waited for the one before it is told what it said.
    const note = told && last && this.now() - last.at <= LANE_MEMORY_MS ? sameWorkNote(home, last, this.now()) : ""
    let released = false
    return {
      holderId: id,
      note,
      waitedMs,
      setTaskId: (taskId: string) => {
        mine.taskId = taskId
        try { this.leases?.setTask(id, taskId, this.now()) } catch { /* the map has it */ }
      },
      release: ({ text, ok, ran = true }) => {
        if (released) return
        released = true
        try { this.leases?.release(id) } catch (e: any) {
          this.opts.log?.(`[${agentId}] ${home}: lease row ${id} not deleted (${e?.message ?? e}); the next boot clears it`)
        }
        if (ran) this.ended.set(endedKey, { at: this.now(), text, ok })
        this.prune()
        if (this.homeHolders.get(lane) !== mine) return
        this.homeHolders.delete(lane)
        // The next run reads which session to continue only once this one
        // has finished its own wrap-up.
        this.homeSettling.add(lane)
        setImmediate(() => { this.homeSettling.delete(lane); this.onFree?.() })
      },
    }
  }

}

function homeLane(agentId: string, home: string): string {
  return `${agentId}\u0000home:${home}`
}

/** How often a home held from outside this process is read again. */
const ROW_REREAD_MS = 1000

/** Why the queue holds a run on its home, as the Queue page shows it. */
export function homeWaitReason(home: string, by: HomeBlocker): WaitReason {
  return { kind: "home", text: `home ${home} busy`, behind: by.name }
}

interface HomeHolder { holderId: string; taskId?: string; startedAt: number }

/** The rows WorkLanes reads and writes (coord/leases.ts CoordLeaseStore). */
export type HomeLeaseRows = Pick<CoordLeaseStore, "acquire" | "release" | "setTask" | "holder">

export interface HomeHolderInfo {
  holderId: string
  taskId?: string
  /** When the run took the home; for a guest row, its last claim. */
  startedAt: number
  kind: "local" | "guest"
  /** Epoch ms a guest row ends unless renewed; null for a local run. */
  expiresAt: number | null
  grantId?: string
}

function rowState(row: CoordLease): string {
  return row.holderKind === "guest"
    ? `a guest of grant ${row.grantId ?? "?"} holds it until ${row.expiresAt ? new Date(row.expiresAt).toISOString() : "it releases"}`
    : `a run on node ${row.holderNode}`
}

export interface HomeWaitOptions {
  /** Where the run came from, for the log and the signal. */
  source?: string
  onWait?: (holder: HomeBlocker) => void
  /** The run holds the home from now on. */
  onHold?: (entry: HomeEntry) => void
}

/** Who a run waits for on its home. */
export interface HomeBlocker {
  holderId: string
  taskId?: string
  /** The running task, or the lease when no run started yet. */
  name: string
  state: string
}

export interface HomeWait {
  readonly home: string
  /** Who holds the home; null when this run may take it, or has it. */
  check(): HomeBlocker | null
  /** Takes the home (sets `entry`). Throws ClaimTaken when a row from
   *  outside this process holds it. */
  claim(): void
  /** Set once the run holds the home. Its owner releases it. */
  entry?: HomeEntry
  /** The last one found holding it. */
  blocker?: HomeBlocker
  /** The run stops waiting without the home. */
  leave(): void
  /** The run's time to wait is over: says so once, and by whom it was held. */
  refuse(): { by: string; waitedMs: number }
  refusal?: { by: string; waitedMs: number }
}

export interface HomeEntry extends LaneEntry {
  holderId: string
  /** The holder's running task, once it runs (the task list and events). */
  setTaskId(taskId: string): void
}

function sameWorkNote(key: string, last: Ended, now: number): string {
  const mins = Math.max(0, Math.round((now - last.at) / 60_000))
  const text = last.text.length > NOTE_CLIP ? last.text.slice(0, NOTE_CLIP - 1) + "…" : last.text
  return [
    `${SAME_WORK_MARKER} key=${key}]`,
    `Another run of yours worked on ${key} and ended ${mins === 0 ? "just now" : `${mins} min ago`}${last.ok ? "" : " (it failed)"}. It answered:`,
    text || "(no answer)",
    "",
    "Do not do again what it already did. Check the live state, build on it, or say it is already done.",
    "",
    "The new message:",
    "",
  ].join("\n")
}