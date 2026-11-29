import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { RunStore } from "../src/workflows"
import { RunIndex } from "../src/workflows/run-index"
import { scanRuns } from "../src/daemon/workflow-health"

// #2648 step 2: GET /agents polls the runs every few seconds. Once the index
// is built it answers from the index alone, and ended runs past retention
// move to _archive/ so the folders stop growing.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "run-sum-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

const runFile = (id: string) => join(dir, "_runs", `${id}.jsonl`)
function age(id: string, days: number) {
  const t = new Date(Date.now() - days * 86_400_000)
  utimesSync(runFile(id), t, t)
}
function make(store: RunStore, key: string, status: "completed" | "failed" | "paused" | "running", meta?: Record<string, string>) {
  const run = store.create({ workflowId: "wf", initialPending: ["a"], entityRef: { backend: "manual", id: key }, meta } as any)
  if (status !== "running") store.setStatus(run.id, status)
  return run.id
}

describe("RunStore.summaries (#2648 step 2)", () => {
  it("is null until the index is built, then answers without opening a file", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    const open = make(store, "o", "paused", { title: "Waiting on Anis", startedBy: "pm-agent" })
    const done = make(store, "d", "completed")
    store.create({ workflowId: "task", initialPending: ["a"], entityRef: { backend: "task", id: "t" } })
    expect(store.summaries()).toBeNull()
    await store.buildIndex()
    const reads = vi.spyOn(store as any, "readRun")
    const all = store.summaries()!
    expect(all.map((r) => r.id).sort()).toEqual([open, done].sort())
    expect(store.summaries({ active: true })!.map((r) => r.id)).toEqual([open])
    expect(store.summary(open)).toMatchObject({ id: open, workflowId: "wf", status: "paused", parentRunId: null, meta: { title: "Waiting on Anis", startedBy: "pm-agent" } })
    expect(reads).not.toHaveBeenCalled()
  })

  it("matches what list() reads from the files", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    for (let i = 0; i < 6; i++) { const id = make(store, `r${i}`, i % 2 ? "completed" : "paused"); age(id, i / 10) }
    await store.buildIndex()
    const pick = (r: any) => ({ id: r.id, workflowId: r.workflowId, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt })
    expect(store.summaries({ limit: 4 })!.map(pick)).toEqual(store.list({ limit: 4 }).map(pick))
  })

  it("fills entries saved before step 2 after the index is ready", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    const id = make(store, "old", "completed")
    await store.buildIndex()
    // An index file as 0.327 wrote it: no id, createdAt or title.
    const file = join(dir, "_index", ".runs.json")
    const saved = JSON.parse(readFileSync(file, "utf-8"))
    for (const [, s] of saved.entries) { delete s.id; delete s.createdAt; delete s.parentRunId }
    writeFileSync(file, JSON.stringify(saved))
    const fresh = new RunIndex([join(dir, "_runs"), join(dir, "_tasks")], file)
    const read = vi.fn((p: string) => (store as any).readRun(p, false))
    const r = await fresh.build(read)
    expect(fresh.ready).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    expect(r.read).toBe(1)
    expect([...fresh.entries.values()][0]).toMatchObject({ id, status: "completed" })
  })
})

describe("RunStore.runStatuses (#2648 step 2)", () => {
  it("gives the routines list and health monitor what scanRuns read, without the walk", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    for (let i = 0; i < 5; i++) { const id = make(store, `s${i}`, i % 2 ? "failed" : "completed"); age(id, i) }
    expect(store.runStatuses()).toBeNull()
    await store.buildIndex()
    const reads = vi.spyOn(store as any, "readRun")
    expect(store.runStatuses(3)).toEqual(scanRuns(join(dir, "_runs"), 3))
    expect(reads).not.toHaveBeenCalled()
  })
})

describe("RunStore.archiveEnded (#2648 step 2)", () => {
  it("moves ended runs past retention, keeps open and recent ones, and get() still finds them", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    const oldDone = make(store, "a", "completed"); age(oldDone, 9)
    const oldFailed = make(store, "b", "failed"); age(oldFailed, 30)
    const oldPaused = make(store, "c", "paused"); age(oldPaused, 30)
    const oldRunning = make(store, "d", "running"); age(oldRunning, 30)
    const newDone = make(store, "e", "completed"); age(newDone, 2)
    expect(await store.archiveEnded(7)).toBe(0) // index not built: nothing moves
    await store.buildIndex()
    const pause = vi.fn(async () => {})
    expect(await store.archiveEnded(7, { batch: 1, pause })).toBe(2)
    expect(pause).toHaveBeenCalled()
    expect(existsSync(runFile(oldDone))).toBe(false)
    expect(existsSync(join(dir, "_archive", `${oldDone}.jsonl`))).toBe(true)
    for (const id of [oldPaused, oldRunning, newDone]) expect(existsSync(runFile(id))).toBe(true)
    expect(store.list().map((r) => r.id).sort()).toEqual([oldPaused, oldRunning, newDone].sort())
    expect(store.summaries()!.map((r) => r.id)).not.toContain(oldFailed)
    expect(store.get(oldFailed)).toMatchObject({ id: oldFailed, status: "failed" })
    // A second build does not bring them back.
    await store.buildIndex()
    expect(store.list()).toHaveLength(3)
  })

  it("leaves a run written since the index saw it, and 0 turns it off", async () => {
    const store = new RunStore({ baseDir: dir, nodeId: "mac" })
    const id = make(store, "a", "completed"); age(id, 9)
    await store.buildIndex()
    expect(await store.archiveEnded(0)).toBe(0)
    age(id, 0) // touched by another process after the build
    expect(await store.archiveEnded(7)).toBe(0)
    expect(existsSync(runFile(id))).toBe(true)
  })
})
