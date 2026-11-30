import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { changedBetween, snapshotFolders } from "../src/agents/run-file-snapshot"
import { runFileHtml, runFilesOf } from "../src/daemon/ui/pages/wall-files"

// #2777 review: what a run changed on disk, found by comparing the agent's
// workspace and project before and after, so cp, mv, touch and scripts show
// in Run artifacts even when the transcript does not name the file.

let ws = "", project = ""
beforeEach(() => {
  ws = mkdtempSync(join(tmpdir(), "snap-ws-"))
  project = mkdtempSync(join(tmpdir(), "snap-pj-"))
  mkdirSync(join(ws, "notes"))
  writeFileSync(join(ws, "notes", "a.md"), "a")
  writeFileSync(join(ws, "keep.txt"), "k")
  writeFileSync(join(project, "src.ts"), "x")
})
afterEach(() => { rmSync(ws, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }) })

describe("run file snapshot (#2777)", () => {
  it("finds files made by cp, mv, touch and a script, in the workspace and the project", async () => {
    const before = await snapshotFolders([ws, project])
    copyFileSync(join(ws, "notes", "a.md"), join(ws, "notes", "copy.md"))      // cp
    renameSync(join(ws, "keep.txt"), join(ws, "moved.txt"))                    // mv
    const later = new Date(Date.now() + 5_000)
    utimesSync(join(project, "src.ts"), later, later)                          // touch
    writeFileSync(join(project, "out.json"), "{}")                             // a script's output
    const after = await snapshotFolders(before.roots)
    expect(changedBetween(before, after)).toEqual([
      { path: join(project, "out.json"), op: "wrote" },
      { path: join(project, "src.ts"), op: "edited" },
      { path: join(ws, "moved.txt"), op: "wrote" },
      { path: join(ws, "notes", "copy.md"), op: "wrote" },
    ].sort((a, b) => a.path.localeCompare(b.path)))
  })

  it("leaves out dot files, dot folders and node_modules", async () => {
    const before = await snapshotFolders([ws])
    mkdirSync(join(ws, ".cache")); writeFileSync(join(ws, ".cache", "x"), "1")
    writeFileSync(join(ws, ".env"), "SECRET=1")
    mkdirSync(join(ws, "node_modules")); writeFileSync(join(ws, "node_modules", "y.js"), "1")
    const after = await snapshotFolders([ws])
    expect(changedBetween(before, after)).toEqual([])
    expect([...after.files.keys()].some((p) => p.includes(".cache") || p.includes(".env") || p.includes("node_modules"))).toBe(false)
  })

  it("does not compare a walk that stopped at a limit", async () => {
    const before = await snapshotFolders([ws], { files: 1 })
    expect(before.partial).toBe(true)
    writeFileSync(join(ws, "new.txt"), "n")
    expect(changedBetween(before, await snapshotFolders([ws]))).toEqual([])
  })

  it("Run artifacts lists compared files once, beside the transcript's", () => {
    const transcript = [
      `→ Write({"file_path":"notes/a.md","content":"a"})`,
      `→ Read({"file_path":"src.ts"})`,
    ].join("\n")
    const r = runFilesOf(transcript, "", [
      { path: "/w/ws/notes/a.md", op: "edited" },     // already written in the log: kept as it is
      { path: "/w/pj/src.ts", op: "edited" },         // only read in the log: now edited
      { path: "/w/ws/notes/copy.md", op: "wrote" },   // not in the log at all
    ])
    const by = Object.fromEntries(r.files.map((f) => [f.path, f]))
    expect(r.files).toHaveLength(3)
    expect(by["notes/a.md"].op).toBe("wrote")
    expect(by["notes/a.md"].compared).toBeUndefined()
    expect(by["src.ts"]).toMatchObject({ op: "edited", compared: true })
    expect(by["/w/ws/notes/copy.md"]).toMatchObject({ op: "wrote", compared: true, n: 1 })
    expect(runFileHtml(by["/w/ws/notes/copy.md"])).toContain("found by comparing the workspace and project before and after it")
    // A record without the field reads as before.
    expect(runFilesOf(transcript, "").files).toHaveLength(2)
  })
})
