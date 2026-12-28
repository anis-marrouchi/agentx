import type Database from "better-sqlite3"
import { randomBytes } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import { JOB_NOTE_MAX } from "@/jobs/store"
import { FULL_RUN_MARK } from "@/jobs/lean-wake"
import { groupAlive, OUTPUT_FILE, processStart, readExit, readPid } from "./run"

// --- A background command that ends wakes its agent, once (#3881) ---
//
// `agentx background -- <command>` registers the command here, then starts it
// (background/run.ts). Every few seconds the daemon looks at each command
// that has not ended. When one ended, died or never started, the agent that
// started it is woken:
//   - its job is open: the job's next run, under the job's own caps;
//   - the job is at its caps, or the agent had many such runs this hour: a
//     notice at the head of its next run;
//   - else: a run in the chat the command was started from.
// "Told" is written with the job's wake in one transaction, or when the run
// begins, so a restart neither loses the wake nor repeats it.

const MIN = 60_000
const HOUR = 60 * MIN
export const LOOK_EVERY_MS = 5_000
/** No pid file this long after registering: the command never started. */
const START_MS = MIN
/** Told commands and their output are deleted after this. */
export const KEEP_MS = 7 * 24 * HOUR
/** An agent that could not be told for this long is not told any more. */
const GIVE_UP_MS = 24 * HOUR
const RETRY_MS = MIN
const LABEL_MAX = 120
export const MAX_OPEN = 20
/** Runs outside a job one agent may get for its commands in an hour. */
export const TURNS_PER_HOUR = 6
/** Commands told in one wake: what fits a job's note. */
const PER_WAKE = 3

export type Outcome = "exit" | "died" | "unstarted"
export type ToldHow = "job" | "turn" | "notice" | "nobody"

export interface BackgroundCommand {
  id: string
  agentId: string
  channel: string
  chatId: string
  jobId: string | null
  label: string
  dir: string
  startedAt: number
  procStart: string | null
  endedAt: number | null
  outcome: Outcome | null
  exitCode: number | null
  toldAt: number | null
}

export interface BackgroundDeps {
  db: Database.Database
  /** Folder that holds one folder per command. */
  root: string
  hasAgent: (agentId: string) => boolean
  /** A run is on this job, or in this chat, now: it would never see the wake. */
  busy: (c: BackgroundCommand) => boolean
  /** The job may not be woken again: its cap of wakes or cost is reached. */
  jobAtCap: (jobId: string) => boolean
  /** Arm the job's wake. False when the job takes none (closed, blocked). */
  wakeJob: (jobId: string, note: string) => boolean
  /** Start a run in the command's chat. Calls `began` when it really begins;
   *  resolves true when it began or is sure to. */
  turn: (c: BackgroundCommand, text: string, began: () => void) => Promise<boolean>
  /** Add a line for the agent's next run. False while its notices are full. */
  notice: (agentId: string, text: string) => boolean
  log: (msg: string) => void
  now?: () => number
  alive?: (pgid: number) => boolean
  procStart?: (pid: number) => string | null
}

const toCommand = (r: any): BackgroundCommand => ({
  id: r.id, agentId: r.agent_id, channel: r.channel, chatId: r.chat_id, jobId: r.job_id, label: r.label, dir: r.dir,
  startedAt: r.started_at, procStart: r.proc_start, endedAt: r.ended_at, outcome: r.outcome, exitCode: r.exit_code, toldAt: r.told_at,
})

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

function lasted(ms: number): string {
  if (ms < MIN) return `${Math.max(1, Math.round(ms / 1000))} s`
  const min = Math.round(ms / MIN)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

/** One line on how the command ended, and where its output is. */
export function endedLine(c: BackgroundCommand): string {
  const what = c.outcome === "exit" ? `ended with exit code ${c.exitCode} after ${lasted((c.endedAt ?? c.startedAt) - c.startedAt)}`
    : c.outcome === "died" ? "stopped without an exit code (killed, or the machine or service restarted)"
    : "never started"
  return `Background command ${c.id} "${c.label}" ${what}. Output: ${join(c.dir, OUTPUT_FILE)}`
}

export class BackgroundCommands {
  private now: () => number
  private alive: (pgid: number) => boolean
  private procStart: (pid: number) => string | null
  /** Commands whose pid this daemon has checked against its start time. */
  private checked = new Set<string>()
  /** Commands whose own run is about to start. */
  private starting = new Set<string>()
  private retryAt = new Map<string, number>()
  private prunedAt = 0

  constructor(private deps: BackgroundDeps) {
    this.now = deps.now ?? Date.now
    this.alive = deps.alive ?? groupAlive
    this.procStart = deps.procStart ?? processStart
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS background_commands (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        job_id TEXT,
        label TEXT NOT NULL,
        dir TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        proc_start TEXT,
        ended_at INTEGER,
        outcome TEXT,
        exit_code INTEGER,
        told_at INTEGER,
        told_how TEXT
      );
      CREATE INDEX IF NOT EXISTS background_commands_untold ON background_commands (told_at);
    `)
  }

  attach(everyMs = LOOK_EVERY_MS): () => void {
    const t = setInterval(() => this.look(), everyMs)
    t.unref?.()
    return () => clearInterval(t)
  }

  get(id: string): BackgroundCommand | null {
    const r = this.deps.db.prepare("SELECT * FROM background_commands WHERE id = ?").get(id)
    return r ? toCommand(r) : null
  }

  /** Register a command that is about to start; its folder is made here. */
  register(input: { agentId: string; channel: string; chatId: string; jobId: string | null; label: string }): { ok: true; command: BackgroundCommand } | { ok: false; error: string } {
    const { db } = this.deps
    const open = db.prepare("SELECT COUNT(*) AS n FROM background_commands WHERE agent_id = ? AND ended_at IS NULL").get(input.agentId) as { n: number }
    if (open.n >= MAX_OPEN) return { ok: false, error: `${input.agentId} already has ${open.n} background commands running, the most it may have` }
    const id = `cmd-${randomBytes(4).toString("hex")}`
    const dir = join(this.deps.root, id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const label = clip(input.label.replace(/\s+/g, " ").trim(), LABEL_MAX) || "command"
    db.prepare("INSERT INTO background_commands (id, agent_id, channel, chat_id, job_id, label, dir, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.agentId, input.channel, input.chatId, input.jobId, label, dir, this.now())
    this.deps.log(`[background] ${id} of ${input.agentId} registered: ${label}`)
    return { ok: true, command: this.get(id)! }
  }

  /** One pass: find what ended, tell who has not been told. */
  look(): void {
    try {
      const rows = (this.deps.db.prepare("SELECT * FROM background_commands WHERE told_at IS NULL ORDER BY started_at").all() as any[]).map(toCommand)
      const ended = rows.map((c) => (c.endedAt === null ? this.check(c) : c)).filter((c): c is BackgroundCommand => !!c)
      this.tell(ended)
      if (this.now() - this.prunedAt >= HOUR) this.prune()
    } catch (e: any) {
      this.deps.log(`[background] check failed: ${e?.message ?? e}`)
    }
  }

  /** The command with its end written, or null while it runs. */
  private check(c: BackgroundCommand): BackgroundCommand | null {
    const code = readExit(c.dir)
    if (code !== null) return this.end(c, "exit", code)
    const pid = readPid(c.dir)
    if (pid === null) return this.now() - c.startedAt >= START_MS ? this.end(c, "unstarted", null) : null
    if (this.alive(pid) && this.samePid(c, pid)) return null
    // It may have ended between the first read and the look at its process.
    const late = readExit(c.dir)
    return late !== null ? this.end(c, "exit", late) : this.end(c, "died", null)
  }

  /** The pid is still this command's. Asked once per command and daemon
   *  start: only a machine restart gives a watched pid to another process. */
  private samePid(c: BackgroundCommand, pid: number): boolean {
    if (this.checked.has(c.id)) return true
    const start = this.procStart(pid)
    if (c.procStart && start && start !== c.procStart) return false
    if (!c.procStart && start) this.deps.db.prepare("UPDATE background_commands SET proc_start = ? WHERE id = ?").run(start, c.id)
    this.checked.add(c.id)
    return true
  }

  private end(c: BackgroundCommand, outcome: Outcome, exitCode: number | null): BackgroundCommand {
    this.deps.db.prepare("UPDATE background_commands SET ended_at = ?, outcome = ?, exit_code = ? WHERE id = ? AND ended_at IS NULL").run(this.now(), outcome, exitCode, c.id)
    this.checked.delete(c.id)
    const now = this.get(c.id)!
    this.deps.log(`[background] ${endedLine(now)}`)
    return now
  }

  /** Mark as told. False when one of them already was. */
  private told(ids: string[], how: ToldHow): boolean {
    const set = this.deps.db.prepare("UPDATE background_commands SET told_at = ?, told_how = ? WHERE id = ? AND told_at IS NULL")
    const at = this.now()
    return this.deps.db.transaction(() => ids.map((id) => set.run(at, how, id).changes).every((n) => n > 0))()
  }

  private tell(ended: BackgroundCommand[]): void {
    const groups = new Map<string, BackgroundCommand[]>()
    for (const c of ended) {
      if (this.starting.has(c.id) || (this.retryAt.get(c.id) ?? 0) > this.now()) continue
      const key = JSON.stringify([c.agentId, c.jobId ?? [c.channel, c.chatId]])
      groups.set(key, [...(groups.get(key) ?? []), c])
    }
    for (const group of groups.values()) {
      // One that cannot be told does not keep the others waiting.
      try { this.tellGroup(group.slice(0, PER_WAKE)) } catch (e: any) { this.deps.log(`[background] ${group[0].id}: could not tell ${group[0].agentId}: ${e?.message ?? e}`) }
    }
  }

  private tellGroup(group: BackgroundCommand[]): void {
    const { deps } = this
    const c = group[0]
    const ids = group.map((g) => g.id)
    if (this.now() - (c.endedAt ?? 0) >= GIVE_UP_MS) {
      this.told([c.id], "nobody")
      deps.log(`[background] ${c.id}: ${c.agentId} could not be told for a day, given up`)
      return
    }
    if (!deps.hasAgent(c.agentId) || deps.busy(c)) return
    const lines = group.map(endedLine).join("\n")

    if (c.jobId && deps.jobAtCap(c.jobId)) return this.tellNotice(c, ids, lines)
    if (c.jobId) {
      // The mark keeps the wake out of the hourly batch (jobs/lean-wake.ts).
      const note = `${clip(lines, JOB_NOTE_MAX - FULL_RUN_MARK.length - 1)} ${FULL_RUN_MARK}`
      const armed = deps.db.transaction(() => deps.wakeJob(c.jobId!, note) && this.told(ids, "job"))()
      if (armed) { deps.log(`[background] ${ids.join(", ")}: ${c.agentId} woken (job ${c.jobId})`); return }
    }
    const turns = deps.db.prepare("SELECT COUNT(*) AS n FROM background_commands WHERE agent_id = ? AND told_how = 'turn' AND told_at > ?").get(c.agentId, this.now() - HOUR) as { n: number }
    if (turns.n >= TURNS_PER_HOUR) return this.tellNotice(c, ids, lines)

    for (const id of ids) this.starting.add(id)
    let began = false
    const begin = () => {
      if (began) return
      began = true
      this.told(ids, "turn")
      deps.log(`[background] ${ids.join(", ")}: ${c.agentId} woken (a run in ${c.channel}:${c.chatId})`)
    }
    const text = `[agentx:background-ended] ${lines}\nYou started ${group.length > 1 ? "these commands" : "this command"} in this chat. Go on with the work it was for. This reply is not posted: send the result to whoever waits for it.`
    void deps.turn(c, text, begin)
      .then((sure) => { if (sure) begin() }, (e: any) => deps.log(`[background] ${c.id}: could not wake ${c.agentId}: ${e?.message ?? e}`))
      .finally(() => {
        for (const id of ids) {
          this.starting.delete(id)
          if (began) this.retryAt.delete(id)
          else this.retryAt.set(id, this.now() + RETRY_MS)
        }
      })
  }

  private tellNotice(c: BackgroundCommand, ids: string[], lines: string): void {
    if (!this.deps.notice(c.agentId, lines)) return
    this.told(ids, "notice")
    this.deps.log(`[background] ${ids.join(", ")}: a notice for ${c.agentId}'s next run`)
  }

  private prune(): void {
    this.prunedAt = this.now()
    const { db } = this.deps
    for (const r of db.prepare("SELECT id, dir FROM background_commands WHERE told_at < ?").all(this.now() - KEEP_MS) as Array<{ id: string; dir: string }>) {
      rmSync(r.dir, { recursive: true, force: true })
      db.prepare("DELETE FROM background_commands WHERE id = ?").run(r.id)
    }
  }
}
