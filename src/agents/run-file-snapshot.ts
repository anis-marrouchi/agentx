// --- What a run changed on disk, by comparing folders before and after (#2777) ---
//
// The transcript names the files a run's tools wrote, and the shell
// redirects it can read. A script, cp, mv, touch or a clipped command
// changes files the transcript never names. So at the run's start the node
// notes each file's mtime and size in the agent's workspace and its project,
// and at the end compares: a file that is new or whose mtime or size moved
// is one the run (or something beside it) changed.
//
// Left out: names starting with a dot (the owner, #2455) and node_modules, and
// links, so the walk stays inside the folder. The walk stops at MAX_FILES
// files or MAX_MS; a partial walk is not compared, so it never lists
// unwalked files as new. Files removed during the run are not listed: the
// Run artifacts list shows what a run made.

import { lstat, readdir } from "fs/promises"
import { join } from "path"

/** One file's mark: mtime and size. */
type Mark = string

export interface FolderSnapshot {
  roots: string[]
  files: Map<string, Mark>
  /** The walk stopped at a limit: not compared. */
  partial: boolean
}

export interface ChangedFile { path: string; op: "wrote" | "edited" }

export const MAX_FILES = 20_000
export const MAX_MS = 3_000
/** The most changed files kept on a record. */
export const MAX_CHANGED = 200

const skipped = (name: string) => name.startsWith(".") || name === "node_modules"

/** The files below `roots`, dot names and node_modules left out. */
export async function snapshotFolders(roots: string[], limits: { files?: number; ms?: number } = {}): Promise<FolderSnapshot> {
  const maxFiles = limits.files ?? MAX_FILES
  const until = Date.now() + (limits.ms ?? MAX_MS)
  const files = new Map<string, Mark>()
  const uniq = [...new Set(roots.filter(Boolean))]
  const todo = [...uniq]
  let partial = false
  while (todo.length) {
    if (files.size >= maxFiles || Date.now() > until) { partial = true; break }
    const dir = todo.pop()!
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const e of entries) {
      if (skipped(e.name)) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) todo.push(p)
      else if (e.isFile()) {
        try {
          const s = await lstat(p)
          files.set(p, `${s.mtimeMs}:${s.size}`)
        } catch { /* gone since readdir */ }
      }
    }
  }
  return { roots: uniq, files, partial }
}

/** The files new or changed between two snapshots, sorted; [] when either is partial. */
export function changedBetween(before: FolderSnapshot, after: FolderSnapshot): ChangedFile[] {
  if (before.partial || after.partial) return []
  const out: ChangedFile[] = []
  for (const [p, mark] of after.files) {
    const was = before.files.get(p)
    if (was === undefined) out.push({ path: p, op: "wrote" })
    else if (was !== mark) out.push({ path: p, op: "edited" })
  }
  return out.sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_CHANGED)
}
