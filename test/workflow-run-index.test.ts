import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { appendFileSync, mkdtempSync, rmSync, unlinkSync, utimesSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { RunStore } from "../src/workflows"
import { RunIndex } from "../src/workflows/run-index"

// #2648: listing runs stat'ed and read every run file (36k on the Mac) on
// the main thread, on every Hub poll. Once the index is built, a list opens
// only the runs it returns, and the build itself pauses between batches.

let dir: string
const entry = (i: number) => ({ nodeId: `n${i}`, at: new Date(1_800_000_000_000 + i * 1000).toISOString(), idempotencyKey: `k${i}`, output: {} }) as any

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "run-index-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function seed(store: RunStore, n: number, workflowId = "wf") {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const run = store.create({ workflowId, initialPending: ["a"], entityRef: { backend: "manual", id: `${workflowId}-${i}` } })
    ids.push(run.id)
    // Finished: not kept in the read cache, so a list would have to open it.
    store.setStatus(run.id, "completed")
    // Distinct mtimes, so newest-first has one order.
    const t = new Date(Date.now() - (n - i) * 60_000)
    utimesSync(join(dir, "_runs", `${run.id}.jsonl`), t, t)
  }
  return ids
}

describe("RunStore index (#2648)", () => {
  it("lists the same runs from the index as from the files", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 12)
    const open = store.create({ workflowId: "other", initialPending: ["a"], entityRef: { backend: "manual", id: "open" } })
    store.create({ workflowId: "task", initialPending: ["a"], entityRef: { backend: "task", id: "t1" } })
    const fromFiles = {
      all: store.list().map((r) => r.id),
      page: store.list({ limit: 5 }).map((r) => r.id),
      other: store.list({ workflowId: "other" }).map((r) => r.id),
      active: store.list({ active: true }).map((r) => r.id),
      tasks: store.list({ workflowId: "task" }).map((r) => r.id),
    }
    expect(store.index.ready).toBe(false)
    await store.buildIndex()
    expect(store.index.ready).toBe(true)
    expect(store.list().map((r) => r.id)).toEqual(fromFiles.all)
    expect(store.list({ limit: 5 }).map((r) => r.id)).toEqual(fromFiles.page)
    expect(store.list({ workflowId: "other" }).map((r) => r.id)).toEqual(fromFiles.other)
    expect(store.list({ active: true }).map((r) => r.id)).toEqual([open.id])
    expect(fromFiles.active).toContain(open.id)
    expect(store.list({ workflowId: "task" }).map((r) => r.id)).toEqual(fromFiles.tasks)
  })

  it("opens only the runs a page returns, and stats none", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 30)
    await store.buildIndex()
    const reads = vi.spyOn(store as any, "readRun")
    const page = store.list({ limit: 5 })
    expect(page).toHaveLength(5)
    expect(reads).toHaveBeenCalledTimes(5)
    reads.mockClear()
    expect(store.list({ active: true })).toEqual([])
    expect(reads).not.toHaveBeenCalled()
  })

  it("sees this process's writes at once: status, new runs, discard", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    await store.buildIndex()
    const run = store.create({ workflowId: "wf", initialPending: ["a"], entityRef: { backend: "manual", id: "x" } })
    expect(store.list({ active: true }).map((r) => r.id)).toEqual([run.id])
    store.recordExecution({ runId: run.id, entry: entry(1), nextPending: [], status: "completed" })
    expect(store.list({ active: true })).toEqual([])
    expect(store.list().map((r) => r.status)).toEqual(["completed"])
    // Another RunStore on the same folder (the board dashboard) shares it.
    const other = new RunStore({ baseDir: dir, nodeId: "mac" })
    expect(other.index).toBe(store.index)
    other.discard(run.id)
    expect(store.list()).toEqual([])
  })

  it("a rebuild opens only files that changed, and drops files gone from disk", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    const ids = seed(store, 6)
    expect((await store.buildIndex()).read).toBe(6)
    expect((await store.buildIndex()).read).toBe(0)
    // Another process reopens one run and deletes another.
    const path = join(dir, "_runs", `${ids[0]}.jsonl`)
    const reopened = { ...store.get(ids[0])!, status: "paused", updatedAt: new Date().toISOString() }
    appendFileSync(path, JSON.stringify({ v: 2, kind: "snapshot", run: reopened }) + "\n")
    unlinkSync(join(dir, "_runs", `${ids[1]}.jsonl`))
    expect((await store.buildIndex()).read).toBe(1)
    expect(store.list({ active: true }).map((r) => r.id)).toEqual([ids[0]])
    expect(store.list().map((r) => r.id)).not.toContain(ids[1])
  })

  it("pauses between batches while it builds", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 25)
    let pauses = 0
    const r = await store.buildIndex({ batch: 10, pause: async () => { pauses++ } })
    expect(r.files).toBe(25)
    // Every 10 files walked, and every 10 files opened.
    expect(pauses).toBe(4)
  })

  it("the build lets timers run: the event loop is not held for the walk", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 40)
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 0)
    try {
      await store.buildIndex({ batch: 5, pause: () => new Promise((r) => setTimeout(r, 1)) })
    } finally {
      clearInterval(timer)
    }
    expect(ticks).toBeGreaterThan(0)
  })

  it("keeps a run noted while a build walks", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 10)
    let late: string | undefined
    await store.buildIndex({
      batch: 3,
      pause: async () => { late ??= store.create({ workflowId: "wf", initialPending: ["a"], entityRef: { backend: "manual", id: "late" } }).id },
    })
    expect(store.list({ active: true }).map((r) => r.id)).toEqual([late])
  })

  it("is saved after a build, so a restart opens no unchanged file", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    seed(store, 8)
    await store.buildIndex()
    // A new process: a fresh index on the same saved file.
    const fresh = new RunIndex([join(dir, "_runs"), join(dir, "_tasks")], join(dir, "_index", ".runs.json"))
    const read = vi.fn(() => null)
    const r = await fresh.build(read)
    expect(read).not.toHaveBeenCalled()
    expect(r.read).toBe(0)
    expect(fresh.entries.size).toBe(8)
  })
})
