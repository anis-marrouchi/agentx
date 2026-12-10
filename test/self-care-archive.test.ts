import { createHash } from "crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { dirname, join } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  collectOld, exec, listArchives, remotePath, restoreArchive, runArchive, testDestination, type ArchiveSettings,
} from "../src/daemon/self-care-archive"
import { SelfCare, type SelfCareDeps } from "../src/daemon/self-care"

const DAY = 86400_000
let root: string, home: string, dataDir: string, dest: string
const now = Date.now()

function file(rel: string, ageDays: number, body = `body of ${rel}\n`): void {
  const p = join(home, rel)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, body)
  const t = (now - ageDays * DAY) / 1000
  utimesSync(p, t, t)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "self-care-archive-test-"))
  home = join(root, "home"); dataDir = join(root, "data"); dest = join(root, "dest")
  mkdirSync(home); mkdirSync(dataDir)
  file(".claude/projects/-w-a/old-1.jsonl", 40)
  file(".claude/projects/-w-a/old-1/subagents/agent-x.jsonl", 40)
  file(".claude/projects/-w-a/new-1.jsonl", 2)
  file(".claude/projects/-w-a/memory/MEMORY.md", 90)
  file(".codex/sessions/2026/10/01/rollout-1.jsonl", 60)
  file("Documents/mine.txt", 400)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const settings = (o: Partial<ArchiveSettings> = {}): ArchiveSettings => ({ mode: "auto", olderThanDays: 30, destination: { kind: "folder", path: dest }, ...o })

describe("collectOld", () => {
  it("takes old session files only: never memory/, never files outside the session folders", async () => {
    const { files } = await collectOld(home, 30, now)
    expect(files.sort()).toEqual([
      ".claude/projects/-w-a/old-1.jsonl",
      ".claude/projects/-w-a/old-1/subagents/agent-x.jsonl",
      ".codex/sessions/2026/10/01/rollout-1.jsonl",
    ])
  })
})

describe("runArchive", () => {
  it("sends, checks, indexes, then removes only the archived files", async () => {
    const out = await runArchive(settings(), { home, dataDir }, now)
    expect(out).toHaveLength(1)
    expect(out[0].action).toBe("sessions archived")
    const [entry] = await listArchives(dataDir)
    expect(entry.files).toBe(3)
    expect(existsSync(join(dest, entry.name))).toBe(true)
    expect(existsSync(join(home, ".claude/projects/-w-a/old-1.jsonl"))).toBe(false)
    expect(existsSync(join(home, ".claude/projects/-w-a/old-1"))).toBe(false) // emptied folder removed
    expect(existsSync(join(home, ".claude/projects/-w-a/new-1.jsonl"))).toBe(true)
    expect(existsSync(join(home, ".claude/projects/-w-a/memory/MEMORY.md"))).toBe(true)
    expect(existsSync(join(home, "Documents/mine.txt"))).toBe(true)
    expect(existsSync(join(home, ".claude/projects"))).toBe(true) // a session root is never removed
    expect(existsSync(join(dataDir, "archive/run.lock"))).toBe(false)
  })

  it("writes no copy of the archive on this disk: it streams to the destination", async () => {
    // A file where a staging folder would go: any local copy or list file fails the run.
    mkdirSync(join(dataDir, "archive"))
    writeFileSync(join(dataDir, "archive", "staging"), "")
    await runArchive(settings(), { home, dataDir }, now)
    const [entry] = await listArchives(dataDir)
    expect(createHash("sha256").update(readFileSync(join(dest, entry.name))).digest("hex")).toBe(entry.sha256)
    expect(readdirSync(join(dataDir, "archive")).sort()).toEqual(["index.json", "staging"])
  })

  it("removes nothing when the destination cannot be written", async () => {
    writeFileSync(join(root, "blocker"), "")
    await expect(runArchive(settings({ destination: { kind: "folder", path: join(root, "blocker", "sub") } }), { home, dataDir }, now)).rejects.toThrow()
    expect(existsSync(join(home, ".claude/projects/-w-a/old-1.jsonl"))).toBe(true)
    expect(await listArchives(dataDir)).toEqual([])
  })

  it("refuses with no destination or mode off", async () => {
    await expect(runArchive(settings({ destination: undefined }), { home, dataDir }, now)).rejects.toThrow(/no archive destination/)
    await expect(runArchive(settings({ mode: "off" }), { home, dataDir }, now)).rejects.toThrow(/off/)
  })

  it("does nothing when no file is old enough", async () => {
    expect(await runArchive(settings({ olderThanDays: 500 }), { home, dataDir }, now)).toEqual([])
    expect(await listArchives(dataDir)).toEqual([])
  })
})

describe("restoreArchive", () => {
  it("brings the files back by date and keeps files that exist", async () => {
    await runArchive(settings(), { home, dataDir }, now)
    file(".codex/sessions/2026/10/01/rollout-1.jsonl", 0, "edited since\n")
    const date = new Date(now).toISOString().slice(0, 10)
    expect(await restoreArchive(date, settings(), { home, dataDir })).toHaveLength(1)
    expect(readFileSync(join(home, ".claude/projects/-w-a/old-1.jsonl"), "utf-8")).toBe("body of .claude/projects/-w-a/old-1.jsonl\n")
    expect(readFileSync(join(home, ".claude/projects/-w-a/old-1/subagents/agent-x.jsonl"), "utf-8")).toContain("agent-x")
    expect(readFileSync(join(home, ".codex/sessions/2026/10/01/rollout-1.jsonl"), "utf-8")).toBe("edited since\n")
  })

  it("refuses an archive whose checksum changed", async () => {
    await runArchive(settings(), { home, dataDir }, now)
    const [entry] = await listArchives(dataDir)
    writeFileSync(join(dest, entry.name), "not the archive")
    await expect(restoreArchive(entry.date, settings(), { home, dataDir })).rejects.toThrow(/checksum/)
  })

  it("names a date with no archive", async () => {
    await expect(restoreArchive("2001-01-01", settings(), { home, dataDir })).rejects.toThrow(/no archive for 2001-01-01/)
  })
})

describe("exec", () => {
  it("resolves only after the stdout file is fully written", async () => {
    const src = join(root, "big.bin"), out = join(root, "out.bin")
    writeFileSync(src, Buffer.alloc(8 * 1024 * 1024, 7))
    await exec("cat", [src], out)
    expect(readFileSync(out).length).toBe(8 * 1024 * 1024)
  })
})

describe("testDestination and remotePath", () => {
  it("writes, checks and removes a probe file", async () => {
    expect(await testDestination({ kind: "folder", path: dest })).toMatch(/works/)
    expect(existsSync(join(dest, ".agentx-archive-test"))).toBe(false)
  })
  it("quotes remote paths but lets ~/ expand", () => {
    expect(remotePath("~/backups/a b")).toBe("~/'backups/a b'")
    expect(remotePath("/x/it's")).toBe(`'/x/it'\\''s'`)
  })
})

describe("self-care fixDisk (asked by the owner of machine.disk_low)", () => {
  const deps = (lines: string[]): SelfCareDeps => ({
    sample: async () => ({ at: 0, memTotalMB: 16384, memAvailableMB: 6000, swapTotalMB: 0, swapUsedMB: 0, swapGrows: true, diskFreeMB: 1000, load1: 1, cpuCount: 8 }),
    ps: async () => "", isAgentx: async () => true, kill: () => {}, takeWorstStallMs: () => 0,
    run: async () => "", sizeMB: async () => 0, inUseText: () => "", now: () => now, log: (l) => lines.push(l),
  })
  const paths = () => ({ dataDir, logDirs: [], tmpDir: join(root, "tmp"), liveRelease: join(root, "rel"), home })

  it("auto mode archives with less free disk than the archive's size, with no local copy", async () => {
    file(".claude/projects/-w-a/old-big.jsonl", 40, "x".repeat(3 * 1024 * 1024))
    mkdirSync(join(dataDir, "archive"))
    writeFileSync(join(dataDir, "archive", "staging"), "")
    const low = deps([])
    low.sample = async () => ({ ...(await deps([]).sample()), diskFreeMB: 1 })
    const freed = await new SelfCare(() => ({ enabled: true, intervalMinutes: 5, lowDiskMB: 5120, archive: settings() }), paths(), low).fixDisk().then((r) => r.freed)
    expect(freed.find((f) => f.action === "sessions archived")?.freedMB).toBe(3)
    expect(existsSync(join(home, ".claude/projects/-w-a/old-big.jsonl"))).toBe(false)
  })

  it("auto mode archives when disk stays low", async () => {
    const lines: string[] = []
    const freed = await new SelfCare(() => ({ enabled: true, intervalMinutes: 5, lowDiskMB: 5120, archive: settings() }), paths(), deps(lines)).fixDisk().then((r) => r.freed)
    expect(freed.map((f) => f.action)).toContain("sessions archived")
    expect(lines.some((l) => l.startsWith("[self-care] sessions archived:"))).toBe(true)
  })

  it("card mode only suggests, and says when no destination is set", async () => {
    const lines: string[] = []
    await new SelfCare(() => ({ enabled: true, intervalMinutes: 5, lowDiskMB: 5120, archive: settings({ mode: "card", destination: undefined }) }), paths(), deps(lines)).fixDisk()
    expect(lines.find((l) => l.includes("suggest: archive 3 conversation files"))).toMatch(/no destination set/)
    expect(existsSync(join(home, ".claude/projects/-w-a/old-1.jsonl"))).toBe(true)
  })
})
