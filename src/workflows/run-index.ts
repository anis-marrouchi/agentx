import { readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "fs"
import { resolve } from "path"
import type { RunStatus, WorkflowRun } from "./types"

// --- RunIndex (#2648) ---
//
// What a run list needs to know of each run, without opening its file:
// workflow, status, last update, and the file's mtime and size. On the Mac
// _runs held 36k files (556 MB); listing runs stat'ed and read them on the
// main thread on every Hub and app poll, and froze the daemon 10-130 s.
//
// The store notes every write it makes. A build reads the folders in
// batches with a pause between, so the event loop keeps turning; a file
// whose mtime and size match its entry is not opened. The entries are saved
// to one file after each build, so a restart re-reads only what changed.
// Another process writing a run file is caught by the next build.

export interface RunSummary {
  mtime: number
  size: number
  workflowId: string
  status: RunStatus
  updatedAt: string
  /** Step 2 (#2648): what GET /agents needs of a run, so the Hub's poll
   *  never opens a run file. Entries saved before step 2 lack them; the
   *  next build fills them in after the index is ready. */
  id?: string
  createdAt?: string
  parentRunId?: string | null
  title?: string
  startedBy?: string
  startedByRun?: string
}

export interface BuildOptions {
  /** Files handled between pauses. */
  batch?: number
  pause?: () => Promise<void>
}

const FILE_VERSION = 1
/** Bytes of run files read between pauses while a build opens them. */
const PAUSE_BYTES = 1_000_000

export class RunIndex {
  /** By the run file's absolute path. */
  readonly entries = new Map<string, RunSummary>()
  /** True once a build has walked every folder: list() can trust it. */
  ready = false
  private building?: Promise<{ files: number; read: number }>
  private loaded = false
  /** Runs noted while a walk is going: kept even if the walk missed them.
   *  A path set, not an mtime compare: a file's mtime can lag Date.now(). */
  private notedDuringWalk?: Set<string>

  constructor(private readonly dirs: string[], private readonly file: string) {}

  /** A run this process wrote: one stat of its own file. */
  note(path: string, run: WorkflowRun | null): void {
    if (!run) { this.entries.delete(path); return }
    this.notedDuringWalk?.add(path)
    let st: { mtimeMs: number; size: number }
    try { st = statSync(path) } catch { this.entries.delete(path); return }
    this.entries.set(path, summary(run, st))
  }

  forget(path: string): void {
    this.entries.delete(path)
  }

  /** Walks the folders and brings every entry up to date. One build at a
   *  time: a second call gets the one already going. */
  build(read: (path: string) => WorkflowRun | null, opts: BuildOptions = {}): Promise<{ files: number; read: number }> {
    this.building ??= this.walk(read, opts).finally(() => { this.building = undefined })
    return this.building
  }

  private async walk(read: (path: string) => WorkflowRun | null, opts: BuildOptions): Promise<{ files: number; read: number }> {
    const batch = Math.max(1, opts.batch ?? 100)
    const pause = opts.pause ?? (() => new Promise<void>((r) => setImmediate(r)))
    if (!this.loaded) { this.loaded = true; this.load() }
    const noted = new Set<string>()
    this.notedDuringWalk = noted
    try {
      return await this.walkFolders(read, batch, pause, noted)
    } finally {
      this.notedDuringWalk = undefined
    }
  }

  private async walkFolders(read: (path: string) => WorkflowRun | null, batch: number, pause: () => Promise<void>, noted: Set<string>): Promise<{ files: number; read: number }> {
    const seen = new Set<string>()
    let files = 0
    let opened = 0
    let bytes = 0
    const legacy: string[] = []
    for (const dir of this.dirs) {
      let names: string[]
      try { names = readdirSync(dir) } catch { continue }
      for (const name of names) {
        if (!name.endsWith(".jsonl")) continue
        if (++files % batch === 0) await pause()
        const path = resolve(dir, name)
        seen.add(path)
        let st: { mtimeMs: number; size: number }
        try { st = statSync(path) } catch { continue }
        const had = this.entries.get(path)
        if (had && had.mtime === st.mtimeMs && had.size === st.size) {
          if (had.id === undefined) legacy.push(path)
          continue
        }
        // Opening files is the slow part: pause after every `batch` of them
        // and after every MB read, so one pass never holds the thread long.
        opened++
        bytes += st.size
        if (opened % batch === 0 || bytes >= PAUSE_BYTES) { bytes = 0; await pause() }
        const run = read(path)
        if (run) this.entries.set(path, summary(run, st))
        else this.entries.delete(path)
      }
    }
    // Gone from disk. A run noted while this walk was going is kept.
    for (const path of [...this.entries.keys()]) if (!seen.has(path) && !noted.has(path)) this.entries.delete(path)
    this.ready = true
    this.save()
    // Entries saved before step 2 lack what summaries() needs: read them
    // now, the index already serving list() meanwhile.
    if (legacy.length) {
      bytes = 0
      for (let i = 0; i < legacy.length; i++) {
        const path = legacy[i]
        const had = this.entries.get(path)
        if (!had || had.id !== undefined) continue
        let st: { mtimeMs: number; size: number }
        try { st = statSync(path) } catch { this.entries.delete(path); continue }
        bytes += st.size
        if ((i + 1) % batch === 0 || bytes >= PAUSE_BYTES) { bytes = 0; await pause() }
        const run = read(path)
        if (run) this.entries.set(path, summary(run, st))
        else this.entries.delete(path)
        opened++
      }
      this.save()
    }
    return { files, read: opened }
  }

  private load(): void {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf-8")) as { v?: number; entries?: Array<[string, RunSummary]> }
      if (data.v !== FILE_VERSION || !Array.isArray(data.entries)) return
      for (const [path, s] of data.entries) if (typeof path === "string" && s && typeof s.mtime === "number") this.entries.set(path, s)
    } catch { /* none yet, or unreadable: the build reads the files */ }
  }

  private save(): void {
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify({ v: FILE_VERSION, entries: [...this.entries] }))
      renameSync(tmp, this.file)
    } catch { /* the next build tries again; the index in memory stands */ }
  }
}

/** Titles are cut to this many characters in the index. */
const TITLE_MAX = 200

function summary(run: WorkflowRun, st: { mtimeMs: number; size: number }): RunSummary {
  const s: RunSummary = {
    mtime: st.mtimeMs, size: st.size, workflowId: run.workflowId, status: run.status, updatedAt: run.updatedAt,
    id: run.id, createdAt: run.createdAt, parentRunId: run.parentRunId ?? null,
  }
  if (run.meta?.title) s.title = run.meta.title.slice(0, TITLE_MAX)
  if (run.meta?.startedBy) s.startedBy = run.meta.startedBy
  if (run.meta?.startedByRun) s.startedByRun = run.meta.startedByRun
  return s
}
