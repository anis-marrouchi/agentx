import { createHash, randomUUID } from "crypto"
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "fs"
import { resolve, sep } from "path"
import { currentRoot } from "@/events/envelope"
import { RunIndex, type BuildOptions, type RunSummary } from "./run-index"
import { stripSecrets } from "./strip-secrets"
import {
  type EntityRef,
  type NodeExecutionEntry,
  type PausedAt,
  type RunMeta,
  type RunStatus,
  type WorkflowRun,
} from "./types"

// --- RunStore (V2) ---
//
// Home-node-only persistence for dataflow runs. The node that processes the
// triggering event becomes the home node and owns:
//   _runs/<runId>.jsonl                   — append-only run events
//   _index/<backend>__<entityId>.json     — entity -> active runId lookup
//   _tasks/<runId>.jsonl                  — runs that wrap an agent's task
//                                           (#858, workflows.required)
//
// Task runs live apart (#883): one is written per task, so in _runs they
// would push paused workflow runs out of every newest-first window that
// looks for runs to resume. list() leaves them out unless asked; get() and
// every write find a run in either folder.
//
// Event lines come in two shapes:
//   { v: 2, kind: "snapshot", run }         — full run state at a moment
//   { v: 2, kind: "exec", entry, context? } — one node execution
//
// Append a snapshot on create + on status changes (completed/failed/paused);
// append an `exec` on every node completion. The authoritative run state is
// reconstructed by walking the lines in order: start from the last snapshot,
// fold subsequent `exec` entries into `history` + `context` + `pending`.
//
// This replaces the V1 transition-centric record. The entity-index +
// home-node ownership semantics are unchanged.

/** The workflow id of runs that wrap an agent's task (#858). Such runs are
 *  kept in their own folder (_tasks). */
export const TASK_WORKFLOW_ID = "task"

export interface RunStoreOptions {
  baseDir?: string
  /** This daemon's mesh peer id. Stamped as `homeNode` on run creation so
   *  later code can verify ownership before mutating. */
  nodeId: string
}

type RunEventLine =
  | { v: 2; kind: "snapshot"; run: WorkflowRun }
  | {
      v: 2; kind: "exec"; runId: string; entry: NodeExecutionEntry;
      pending: string[];
      status?: RunStatus;
      pausedAt?: PausedAt | null;
      context?: Record<string, Record<string, unknown>>;
      joinCounters?: Record<string, string[]>;
    }

/** One run index per folder in this process (#2648): the daemon and the
 *  board dashboard each hold a RunStore on the same folder, and both must
 *  see the other's writes. */
const INDEXES = new Map<string, RunIndex>()
/** How often a started index re-walks the folders, for writes made by
 *  another process (the CLI). */
const INDEX_REFRESH_MS = 10 * 60_000
const indexTimers = new Set<string>()

/** Open runs kept replayed in memory (#2319). */
const READ_CACHE_MAX = 500
/** Ended runs are kept in that cache only when their file is this small. */
const CACHE_ENDED_MAX_BYTES = 100_000

function readBytes(p: string, from: number, length: number): Buffer {
  const fd = openSync(p, "r")
  try {
    const buf = Buffer.alloc(length)
    const n = readSync(fd, buf, 0, length, from)
    return buf.subarray(0, n)
  } finally {
    closeSync(fd)
  }
}

function parseLine(line: string): RunEventLine | null {
  if (!line.trim()) return null
  try { return JSON.parse(line) as RunEventLine } catch { return null }
}

/** Folds log lines onto a run. `run` is the store's own copy and is changed
 *  in place, so a long log is not copied once per line. */
function replay(run: WorkflowRun | null, text: string): WorkflowRun | null {
  for (const line of text.split("\n")) {
    const evt = parseLine(line)
    if (!evt || evt.v !== 2) continue
    if (evt.kind === "snapshot") run = evt.run
    else if (evt.kind === "exec" && run && run.id === evt.runId) {
      run.history.push(evt.entry)
      run.pending = evt.pending
      run.status = evt.status ?? run.status
      run.pausedAt = evt.pausedAt === null ? undefined : (evt.pausedAt ?? run.pausedAt)
      run.context = evt.context ?? run.context
      run.joinCounters = evt.joinCounters ?? run.joinCounters
      run.updatedAt = evt.entry.at
    }
  }
  return run
}

/** A run as GET /agents sees it (agents/run-workers.ts RunLike). */
export interface RunBrief {
  id: string
  workflowId: string
  status: RunStatus
  parentRunId: string | null
  createdAt: string
  updatedAt: string
  meta: { title?: string; startedBy?: string; startedByRun?: string }
}

function briefOf(s: RunSummary): RunBrief | null {
  if (s.id === undefined || s.createdAt === undefined) return null
  const meta: RunBrief["meta"] = {}
  if (s.title) meta.title = s.title
  if (s.startedBy) meta.startedBy = s.startedBy
  if (s.startedByRun) meta.startedByRun = s.startedByRun
  return { id: s.id, workflowId: s.workflowId, status: s.status, parentRunId: s.parentRunId ?? null, createdAt: s.createdAt, updatedAt: s.updatedAt, meta }
}

function sanitize(s: string): string {
  // Keep the set narrow so the result is always a safe single filename
  // component — `/` is replaced because otherwise it creates unintended
  // subdirectories under _index/ on write.
  return s.replace(/[^a-zA-Z0-9._:#@-]/g, "_").slice(0, 200)
}

/** Stable idempotency key for a node execution given its triggering event.
 *  Same event delivered twice -> same key -> engine drops the duplicate. */
export function idempotencyKey(runId: string, nodeId: string, eventId: string): string {
  return createHash("sha1").update(`${runId}|${nodeId}|${eventId}`).digest("hex").slice(0, 16)
}

export class RunStore {
  readonly baseDir: string
  readonly runsDir: string
  readonly indexDir: string
  /** Task runs (#883): kept out of runsDir. */
  readonly tasksDir: string
  /** Ended workflow runs past retention (#2648 step 2): not walked. */
  readonly archiveDir: string
  readonly nodeId: string
  /** Shared with every RunStore on this folder (#2648). */
  readonly index: RunIndex

  constructor(opts: RunStoreOptions) {
    this.baseDir = opts.baseDir ?? resolve(process.cwd(), ".agentx/workflows")
    this.runsDir = resolve(this.baseDir, "_runs")
    this.indexDir = resolve(this.baseDir, "_index")
    this.tasksDir = resolve(this.baseDir, "_tasks")
    this.archiveDir = resolve(this.baseDir, "_archive")
    this.nodeId = opts.nodeId
    mkdirSync(this.runsDir, { recursive: true })
    mkdirSync(this.indexDir, { recursive: true })
    mkdirSync(this.tasksDir, { recursive: true })
    let index = INDEXES.get(this.baseDir)
    if (!index) {
      index = new RunIndex([this.runsDir, this.tasksDir], resolve(this.indexDir, ".runs.json"))
      INDEXES.set(this.baseDir, index)
    }
    this.index = index
  }

  /** Builds the run index off the request path, then refreshes it every
   *  10 minutes (#2648). Until the first build ends, list() reads the
   *  files as before. Once per folder per process. */
  startIndex(log?: (msg: string) => void, opts: BuildOptions = {}): Promise<void> {
    const t0 = Date.now()
    const first = this.buildIndex(opts).then(
      (r) => log?.(`[workflows] run index ready: ${r.files} runs, ${r.read} read, in ${((Date.now() - t0) / 1000).toFixed(1)}s`),
      (e: any) => log?.(`[workflows] run index build failed: ${e?.message ?? e}`),
    )
    if (!indexTimers.has(this.baseDir)) {
      indexTimers.add(this.baseDir)
      const timer = setInterval(() => {
        this.buildIndex(opts).catch((e: any) => log?.(`[workflows] run index refresh failed: ${e?.message ?? e}`))
      }, INDEX_REFRESH_MS)
      timer.unref?.()
    }
    return first
  }

  /** One walk of the folders, in batches with pauses (#2648). */
  buildIndex(opts: BuildOptions = {}): Promise<{ files: number; read: number }> {
    // Not kept in the read cache: a build reads every run once.
    return this.index.build((p) => this.readRun(p, false), opts)
  }

  /** Where a run's file is: its folder by workflow id when known, else
   *  whichever folder holds it. */
  private runPath(runId: string, workflowId?: string): string {
    if (workflowId !== undefined && workflowId !== TASK_WORKFLOW_ID) return resolve(this.runsDir, `${runId}.jsonl`)
    if (workflowId === TASK_WORKFLOW_ID) {
      // A task run left in _runs by an older version stays where it is.
      const old = resolve(this.runsDir, `${runId}.jsonl`)
      return existsSync(old) ? old : resolve(this.tasksDir, `${runId}.jsonl`)
    }
    const task = resolve(this.tasksDir, `${runId}.jsonl`)
    return existsSync(task) ? task : resolve(this.runsDir, `${runId}.jsonl`)
  }

  private indexPath(entity: EntityRef): string {
    return resolve(this.indexDir, `${entity.backend}__${sanitize(entity.id)}.json`)
  }

  /** Create a new run. Seeds the initial pending queue (typically the
   *  trigger node's immediate successors) and writes an entity-index entry
   *  so future events for the same entity land on this home node. */
  create(args: {
    workflowId: string
    initialPending: string[]
    entityRef: EntityRef
    initialContext?: Record<string, Record<string, unknown>>
    /** Optional parent-run linkage for sub-process children. */
    parentRunId?: string | null
    parentNodeId?: string | null
    rootRunId?: string | null
    depth?: number
    /** Defaults to the current event root, if any. */
    eventRootId?: string
    /** Follow-up runs (#788): title, tags, who started it. */
    meta?: RunMeta
    /** A run id chosen before the run exists (#858: the agent is told it
     *  before its turn starts). Default: a fresh UUID. */
    id?: string
  }): WorkflowRun {
    const now = new Date().toISOString()
    const id = args.id ?? randomUUID()
    const run: WorkflowRun = {
      id,
      workflowId: args.workflowId,
      workflowVersion: 2,
      homeNode: this.nodeId,
      status: "running",
      pausedAt: undefined,
      context: stripSecrets(args.initialContext ?? {}),
      pending: args.initialPending,
      entityRef: args.entityRef,
      history: [],
      parentRunId: args.parentRunId ?? null,
      parentNodeId: args.parentNodeId ?? null,
      rootRunId: args.rootRunId ?? id,
      depth: args.depth ?? 0,
      eventRootId: args.eventRootId ?? currentRoot()?.rootId,
      joinCounters: {},
      ...(args.meta ? { meta: args.meta } : {}),
      createdAt: now,
      updatedAt: now,
    }
    this.appendSnapshot(run)
    this.writeIndex(args.entityRef, run.id)
    return run
  }

  /** Read the latest snapshot of a run by replaying the jsonl log. */
  get(runId: string): WorkflowRun | null {
    const path = this.runPath(runId)
    // Archived past retention (#2648 step 2): one more stat, on a miss only.
    return this.readRun(path) ?? (path.startsWith(this.runsDir + sep) ? this.readRun(resolve(this.archiveDir, `${runId}.jsonl`), false) : null)
  }

  /** Open runs already replayed, by file (#2319). A run file only grows
   *  (lines are appended whole), so a repeat read of an unchanged file is a
   *  stat, and a grown one parses only the bytes added since. Open runs are
   *  re-read every few seconds (GET /agents, the timer sweep) and some logs
   *  are 10-20 MB: reading them whole each time froze the event loop. */
  private readCache = new Map<string, { size: number; mtimeMs: number; run: WorkflowRun | null }>()

  private readRun(p: string, keepEnded = true): WorkflowRun | null {
    let size: number, mtimeMs: number
    try { ({ size, mtimeMs } = statSync(p)) } catch { this.readCache.delete(p); return null }
    let entry = this.readCache.get(p)
    // Shrunk, or rewritten in place: read it again from the start.
    if (entry && (size < entry.size || (size === entry.size && mtimeMs !== entry.mtimeMs))) entry = undefined
    entry ??= { size: 0, mtimeMs, run: null }
    if (size > entry.size) {
      let buf: Buffer
      try { buf = readBytes(p, entry.size, size - entry.size) } catch { return null }
      // Whole lines only: a line still being written is read next time. A
      // last line that is already whole JSON (no newline yet) counts.
      let end = buf.lastIndexOf(0x0a) + 1
      if (end < buf.length && parseLine(buf.subarray(end).toString("utf-8"))) end = buf.length
      entry.run = replay(entry.run, buf.subarray(0, end).toString("utf-8"))
      entry.size += end
    }
    entry.mtimeMs = mtimeMs
    const run = entry.run
    // Open runs, and small ended ones (#2648): a run list re-reads its page
    // on every Hub poll, and an ended run's file no longer changes.
    if (run && (run.status === "running" || run.status === "paused" || (keepEnded && entry.size <= CACHE_ENDED_MAX_BYTES))) {
      this.readCache.delete(p)
      this.readCache.set(p, entry)
      if (this.readCache.size > READ_CACHE_MAX) this.readCache.delete(this.readCache.keys().next().value!)
    } else {
      this.readCache.delete(p)
    }
    // A file written by an older version may still hold a credential. The
    // copy also keeps callers from changing the cached run.
    return run && stripSecrets(run)
  }

  /** Look up the active run id for an entity, if any. */
  getActiveByEntity(entity: EntityRef): string | null {
    const p = this.indexPath(entity)
    if (!existsSync(p)) return null
    try {
      const parsed = JSON.parse(readFileSync(p, "utf-8")) as { runId: string; homeNode: string; updatedAt: string }
      return parsed.runId
    } catch {
      return null
    }
  }

  /** Which node owns a given entity (null if unclaimed). Used by the
   *  dispatcher to decide whether to process locally or forward via mesh. */
  getHomeNodeByEntity(entity: EntityRef): string | null {
    const p = this.indexPath(entity)
    if (!existsSync(p)) return null
    try {
      const parsed = JSON.parse(readFileSync(p, "utf-8")) as { runId: string; homeNode: string; updatedAt: string }
      return parsed.homeNode
    } catch {
      return null
    }
  }

  /** Record a single node's execution. Appends an `exec` line and returns
   *  the updated run snapshot. Idempotent: if an entry with the same
   *  idempotencyKey already exists, the call is a no-op. */
  recordExecution(args: {
    runId: string
    entry: NodeExecutionEntry
    nextPending: string[]
    status?: RunStatus
    pausedAt?: PausedAt | null  // null = clear, undefined = unchanged
    /** Optional updated context snapshot. When provided, replaces the run's
     *  context wholesale (used when a node's output bundle lands).  When
     *  omitted, context is carried forward unchanged. */
    context?: Record<string, Record<string, unknown>>
    /** Optional updated join-counter map. Undefined = carry forward. */
    joinCounters?: Record<string, string[]>
  }): WorkflowRun | null {
    const run = this.get(args.runId)
    if (!run) return null
    if (run.history.some((h) => h.idempotencyKey === args.entry.idempotencyKey)) return run

    const line: RunEventLine = {
      v: 2,
      kind: "exec",
      runId: args.runId,
      entry: args.entry,
      pending: args.nextPending,
      status: args.status,
      pausedAt: args.pausedAt === null ? null : args.pausedAt,
      context: args.context,
      joinCounters: args.joinCounters,
    }
    appendFileSync(this.runPath(args.runId, run.workflowId), JSON.stringify(stripSecrets(line)) + "\n")

    // Refresh the index: completed/failed/canceled runs clear it; running +
    // paused runs keep it so webhook re-entry can still find the home node.
    const nextStatus = args.status ?? run.status
    if (nextStatus === "completed" || nextStatus === "failed" || nextStatus === "canceled") {
      this.clearIndex(run.entityRef)
    } else {
      this.writeIndex(run.entityRef, run.id)
    }

    const path = this.runPath(args.runId, run.workflowId)
    const next = this.readRun(path)
    this.index.note(path, next)
    return next
  }

  /** Mutate status without adding a history entry — used for
   *  pause / resume / cancel commands from the CLI or dashboard. */
  setStatus(runId: string, status: RunStatus): WorkflowRun | null {
    const run = this.get(runId)
    if (!run) return null
    const updated: WorkflowRun = { ...run, status, updatedAt: new Date().toISOString() }
    this.appendSnapshot(updated)
    if (status !== "running" && status !== "paused") this.clearIndex(updated.entityRef)
    return updated
  }

  /** Merge fields into a run's meta (#788). Appends a snapshot, like
   *  setStatus; history and context are carried over as they are. */
  setMeta(runId: string, patch: Partial<RunMeta>): WorkflowRun | null {
    const run = this.get(runId)
    if (!run) return null
    const meta: RunMeta = { tags: [], followUp: false, approvedAtStart: false, ...run.meta, ...patch }
    const updated: WorkflowRun = { ...run, meta, updatedAt: new Date().toISOString() }
    this.appendSnapshot(updated)
    return updated
  }

  /** Merge into a run's meta and replace its pending queue (#858: a plan
   *  written or changed mid-run). Appends a snapshot; history is kept. */
  patch(runId: string, patch: { meta?: Partial<RunMeta>; pending?: string[]; pausedAt?: PausedAt }): WorkflowRun | null {
    const run = this.get(runId)
    if (!run) return null
    const updated: WorkflowRun = {
      ...run,
      ...(patch.meta ? { meta: { tags: [], followUp: false, approvedAtStart: false, ...run.meta, ...patch.meta } } : {}),
      ...(patch.pending ? { pending: patch.pending } : {}),
      ...(patch.pausedAt ? { pausedAt: patch.pausedAt } : {}),
      updatedAt: new Date().toISOString(),
    }
    this.appendSnapshot(updated)
    return updated
  }

  /** Remove a run and its entity index entry, as if it never ran (#858: a
   *  plain question exempted from workflows.required). */
  discard(runId: string): boolean {
    const run = this.get(runId)
    if (!run) return false
    this.clearIndex(run.entityRef)
    const path = this.runPath(runId, run.workflowId)
    this.index.forget(path)
    try { unlinkSync(path); return true } catch { return false }
  }

  /** List runs, newest first. Task runs (#883) are left out unless
   *  `tasks` says otherwise; `workflowId: "task"` lists only them. A run
   *  file last written before `since` (ms) is skipped unread: a run starts
   *  before its file's last write. `before` (ISO) pages: only runs last
   *  updated earlier than it. `active` keeps running and paused runs. */
  list(opts: { workflowId?: string; limit?: number; tasks?: "exclude" | "include" | "only"; since?: number; before?: string; active?: boolean } = {}): WorkflowRun[] {
    const tasks = opts.tasks ?? (opts.workflowId === TASK_WORKFLOW_ID ? "only" : "exclude")
    const dirs = tasks === "only" ? [this.tasksDir] : tasks === "include" ? [this.runsDir, this.tasksDir] : [this.runsDir]
    const files: Array<{ path: string; mtime: number }> = []
    if (this.index.ready) {
      // #2648: from the index, no stat and no read; only the runs the page
      // returns are opened below.
      const prefixes = dirs.map((d) => d + sep)
      for (const [path, s] of this.index.entries) {
        if (!prefixes.some((p) => path.startsWith(p))) continue
        if (opts.since && s.mtime < opts.since) continue
        if (opts.workflowId && s.workflowId !== opts.workflowId) continue
        if (tasks === "exclude" && s.workflowId === TASK_WORKFLOW_ID) continue
        if (opts.before && !(s.updatedAt < opts.before)) continue
        if (opts.active && s.status !== "running" && s.status !== "paused") continue
        files.push({ path, mtime: s.mtime })
      }
    } else for (const dir of dirs) {
      if (!existsSync(dir)) continue
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".jsonl")) continue
        const path = resolve(dir, f)
        let mtime: number
        try { mtime = statSync(path).mtimeMs } catch { continue }
        if (opts.since && mtime < opts.since) continue
        files.push({ path, mtime })
      }
    }
    files.sort((a, b) => b.mtime - a.mtime)
    const out: WorkflowRun[] = []
    for (const f of files) {
      const run = this.readRun(f.path)
      if (!run) continue
      if (opts.workflowId && run.workflowId !== opts.workflowId) continue
      // One an older version left in _runs, until moveTaskRuns() runs.
      if (tasks === "exclude" && run.workflowId === TASK_WORKFLOW_ID) continue
      if (opts.before && !(run.updatedAt < opts.before)) continue
      if (opts.active && run.status !== "running" && run.status !== "paused") continue
      out.push(run)
      if (opts.limit && out.length >= opts.limit) break
    }
    return out
  }

  /** What GET /agents needs of each run, from the index alone: no stat and
   *  no read (#2648 step 2). Null until the index is built, or while an
   *  entry saved before step 2 still lacks its fields: callers fall back to
   *  list(). Task runs left out. Same filters as list(), newest first. */
  summaries(opts: { since?: number; active?: boolean; limit?: number } = {}): RunBrief[] | null {
    if (!this.index.ready) return null
    const prefix = this.runsDir + sep
    const rows: Array<{ mtime: number; brief: RunBrief }> = []
    for (const [path, s] of this.index.entries) {
      if (!path.startsWith(prefix) || s.workflowId === TASK_WORKFLOW_ID) continue
      if (opts.since && s.mtime < opts.since) continue
      if (opts.active && s.status !== "running" && s.status !== "paused") continue
      const brief = briefOf(s)
      if (!brief) return null
      rows.push({ mtime: s.mtime, brief })
    }
    rows.sort((a, b) => b.mtime - a.mtime)
    const out = rows.map((r) => r.brief)
    return opts.limit ? out.slice(0, opts.limit) : out
  }

  /** Workflow id, status and last write of the newest `limit` runs in
   *  _runs, from the index (#2648 step 2): what the routines list and the
   *  workflow health monitor read, which walked and stat'ed every run file
   *  (daemon/workflow-health.ts scanRuns). Null until the index is built. */
  runStatuses(limit = 1000): Array<{ workflowId: string; status: string; at: number }> | null {
    if (!this.index.ready) return null
    const prefix = this.runsDir + sep
    const out: Array<{ workflowId: string; status: string; at: number }> = []
    for (const [path, s] of this.index.entries) if (path.startsWith(prefix)) out.push({ workflowId: s.workflowId, status: s.status, at: s.mtime })
    return out.sort((a, b) => b.at - a.at).slice(0, limit)
  }

  /** One run's summary from the index, by id; null when the index has no
   *  full entry for it (callers fall back to get()). */
  summary(runId: string): RunBrief | null {
    if (!this.index.ready) return null
    const s = this.index.entries.get(resolve(this.runsDir, `${runId}.jsonl`))
    return s ? briefOf(s) : null
  }

  /** Retention for workflow runs (#2648 step 2): ended runs last written
   *  more than `days` ago move to _archive/, out of the folders every list
   *  and index build walks. Running and paused runs stay, however old: a
   *  paused run may wait on a timer or on the owner. Works from the index
   *  only, `batch` moves between pauses; does nothing until the index is
   *  built. get() still finds an archived run. Returns how many moved. */
  async archiveEnded(days: number, opts: BuildOptions = {}): Promise<number> {
    if (!(days > 0) || !this.index.ready) return 0
    const batch = Math.max(1, opts.batch ?? 200)
    const pause = opts.pause ?? (() => new Promise<void>((r) => setImmediate(r)))
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
    const prefix = this.runsDir + sep
    const old: string[] = []
    for (const [path, s] of this.index.entries) {
      if (!path.startsWith(prefix) || s.mtime >= cutoff) continue
      if (s.status === "running" || s.status === "paused") continue
      old.push(path)
    }
    if (!old.length) return 0
    mkdirSync(this.archiveDir, { recursive: true })
    let moved = 0
    for (let i = 0; i < old.length; i++) {
      if (i > 0 && i % batch === 0) await pause()
      const path = old[i]
      // Written since the index saw it (reopened, or resumed): leave it.
      try { if (statSync(path).mtimeMs >= cutoff) continue } catch { this.index.forget(path); continue }
      try { renameSync(path, resolve(this.archiveDir, path.slice(prefix.length))) } catch { continue }
      this.index.forget(path)
      this.readCache.delete(path)
      moved++
    }
    return moved
  }

  /** Every open run (running or paused; task runs left out), newest
   *  first. Reading every run file takes ~10 s on a big store (24k files
   *  on the Mac), so it reads `batch` files at a time and waits on
   *  `pause` (setImmediate) between batches: the daemon keeps answering
   *  webhooks, channels and /health meanwhile (#2145). */
  async listOpenYielding(opts: { batch?: number; pause?: () => Promise<void> } = {}): Promise<WorkflowRun[]> {
    const batch = Math.max(1, opts.batch ?? 50)
    const pause = opts.pause ?? (() => new Promise<void>((r) => setImmediate(r)))
    if (this.index.ready) return this.list({ active: true }).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    const names = readdirSync(this.runsDir).filter((f) => f.endsWith(".jsonl"))
    const out: WorkflowRun[] = []
    for (let i = 0; i < names.length; i++) {
      if (i > 0 && i % batch === 0) await pause()
      const run = this.readRun(resolve(this.runsDir, names[i]))
      if (!run || run.workflowId === TASK_WORKFLOW_ID) continue
      if (run.status === "running" || run.status === "paused") out.push(run)
    }
    return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  }

  /** Task runs still open (#883): their entity index entry is kept until
   *  they end, so this reads the open ones only, however many have ended.
   *  An entry whose run is gone is removed. */
  openTaskRunIds(): string[] {
    if (!existsSync(this.indexDir)) return []
    const ids: string[] = []
    for (const name of readdirSync(this.indexDir)) {
      if (!name.startsWith("task__") || !name.endsWith(".json")) continue
      const p = resolve(this.indexDir, name)
      let runId = ""
      try { runId = String((JSON.parse(readFileSync(p, "utf-8")) as { runId?: unknown }).runId ?? "") } catch { /* unreadable: dropped below */ }
      const run = runId ? this.get(runId) : null
      if (!run) { try { unlinkSync(p) } catch { /* ignore */ } continue }
      ids.push(runId)
    }
    return ids
  }

  /** Retention for task runs (#883): remove ended task runs last written
   *  more than `maxDays` ago. Only old files are read; open runs stay.
   *  Returns how many were removed. */
  pruneTaskRuns(maxDays: number): number {
    if (!(maxDays > 0) || !existsSync(this.tasksDir)) return 0
    const cutoff = Date.now() - maxDays * 24 * 60 * 60 * 1000
    let pruned = 0
    for (const name of readdirSync(this.tasksDir)) {
      if (!name.endsWith(".jsonl")) continue
      const path = resolve(this.tasksDir, name)
      try { if (statSync(path).mtimeMs >= cutoff) continue } catch { continue }
      const run = this.readRun(path)
      if (run && (run.status === "running" || run.status === "paused")) continue
      this.index.forget(path)
      try { unlinkSync(path); pruned++ } catch { /* ignore */ }
    }
    return pruned
  }

  /** Move task runs written to _runs before they had a folder of their own
   *  (0.133.0) into _tasks. Once: a marker file records it is done. */
  moveTaskRuns(): number {
    const marker = resolve(this.tasksDir, ".moved")
    if (existsSync(marker) || !existsSync(this.runsDir)) return 0
    let moved = 0
    for (const name of readdirSync(this.runsDir)) {
      if (!name.endsWith(".jsonl")) continue
      const path = resolve(this.runsDir, name)
      let first = ""
      try { first = readFileSync(path, "utf-8").split("\n", 1)[0] } catch { continue }
      let workflowId: unknown
      try { workflowId = (JSON.parse(first) as { run?: { workflowId?: unknown } }).run?.workflowId } catch { continue }
      if (workflowId !== TASK_WORKFLOW_ID) continue
      this.index.forget(path)
      try { renameSync(path, resolve(this.tasksDir, name)); moved++ } catch { /* left where it is: get() still finds it */ }
    }
    writeFileSync(marker, new Date().toISOString() + "\n")
    return moved
  }

  /** Retention: keep at most `maxRuns` completed/failed/canceled runs
   *  younger than `maxDays`. Running/paused runs are never pruned. */
  prune(policy: { maxRuns: number; maxDays: number }): number {
    if (!existsSync(this.runsDir)) return 0
    const cutoff = Date.now() - policy.maxDays * 24 * 60 * 60 * 1000
    const candidates: Array<{ file: string; run: WorkflowRun; mtime: number }> = []
    for (const name of readdirSync(this.runsDir)) {
      if (!name.endsWith(".jsonl")) continue
      const path = resolve(this.runsDir, name)
      const mtime = statSync(path).mtimeMs
      const run = this.get(name.replace(/\.jsonl$/, ""))
      if (!run) continue
      if (run.status === "running" || run.status === "paused") continue
      candidates.push({ file: path, run, mtime })
    }
    candidates.sort((a, b) => b.mtime - a.mtime)
    let pruned = 0
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      const tooOld = c.mtime < cutoff
      const tooMany = i >= policy.maxRuns
      if (tooOld || tooMany) {
        this.index.forget(c.file)
        try { unlinkSync(c.file); pruned++ } catch { /* ignore */ }
      }
    }
    return pruned
  }

  private appendSnapshot(run: WorkflowRun): void {
    const line: RunEventLine = { v: 2, kind: "snapshot", run }
    const path = this.runPath(run.id, run.workflowId)
    appendFileSync(path, JSON.stringify(stripSecrets(line)) + "\n")
    this.index.note(path, run)
  }

  private writeIndex(entity: EntityRef, runId: string): void {
    writeFileSync(this.indexPath(entity), JSON.stringify({
      runId,
      homeNode: this.nodeId,
      updatedAt: new Date().toISOString(),
    }, null, 2) + "\n")
  }

  private clearIndex(entity: EntityRef): void {
    const p = this.indexPath(entity)
    if (existsSync(p)) {
      try { unlinkSync(p) } catch { /* ignore */ }
    }
  }
}
