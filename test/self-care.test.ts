import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { ResourceSample } from "../src/native/resources"
import {
  SelfCare, agentCli, isScratchName, parseDuration, parsePs, parentless, procName, readingLine, freedLine,
  type SelfCareDeps, type SelfCarePaths,
} from "../src/daemon/self-care"

const MB = 1024 * 1024
const sample = (diskFreeMB: number): ResourceSample => ({
  at: 0, memTotalMB: 16384, memAvailableMB: 6000, swapTotalMB: 0, swapUsedMB: 0, swapGrows: true,
  diskFreeMB, load1: 2, cpuCount: 10,
})

let root: string
let paths: SelfCarePaths
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "self-care-test-"))
  for (const d of ["data/workflows/_runs", "logs", "tmp", "home", "rel/agentx-release-a/dist", "rel/agentx-release-b/dist", "rel/agentx-release-c/dist", "rel/agentx-release-d/dist"]) mkdirSync(join(root, d), { recursive: true })
  for (const r of ["a", "b", "c", "d"]) writeFileSync(join(root, `rel/agentx-release-${r}/dist/cli.js`), "")
  const t = Date.now() / 1000
  ;["a", "b", "c", "d"].forEach((r, i) => utimesSync(join(root, `rel/agentx-release-${r}`), t - 1000 * (4 - i), t - 1000 * (4 - i)))
  paths = { dataDir: join(root, "data"), logDirs: [join(root, "logs")], tmpDir: join(root, "tmp"), liveRelease: join(root, "rel/agentx-release-d"), home: join(root, "home") }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function deps(o: Partial<SelfCareDeps> & { disk?: number[] } = {}): SelfCareDeps & { lines: string[]; killed: number[]; runs: string[] } {
  const lines: string[] = [], killed: number[] = [], runs: string[] = []
  const disks = [...(o.disk ?? [50_000])]
  return {
    lines, killed, runs,
    sample: async () => sample(disks.length > 1 ? disks.shift()! : disks[0]),
    ps: async () => "",
    isAgentx: async () => true,
    kill: (pid) => { killed.push(pid) },
    takeWorstStallMs: () => 0,
    run: async (cmd, args) => { runs.push([cmd.split("/").pop(), ...args].join(" ")); return "" },
    sizeMB: async () => 7,
    inUseText: () => "",
    now: Date.now,
    log: (l) => lines.push(l),
    ...o,
  }
}
const settings = (lowDiskMB = 5120) => () => ({ enabled: true, intervalMinutes: 5, lowDiskMB })

describe("self-care parsing", () => {
  it("reads ps durations on macOS and Linux", () => {
    expect(parseDuration("05:09")).toBe(309)
    expect(parseDuration("14:35:42")).toBe(14 * 3600 + 35 * 60 + 42)
    expect(parseDuration("2-01:00:00")).toBe(2 * 86400 + 3600)
    expect(parseDuration("6:02.90")).toBeCloseTo(362.9)
  })
  it("parses ps lines and names claude/codex", () => {
    const procs = parsePs("  101     1  204800  0.0  0:04.99  45:00 /Users/x/.local/bin/claude -p --verbose\n 102 50 1024 12.5 1:00.00 01:00 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer).app/x\n")
    expect(procs).toHaveLength(2)
    expect(procs[0]).toMatchObject({ pid: 101, ppid: 1, rssMB: 200, ageSec: 2700, command: "/Users/x/.local/bin/claude -p --verbose" })
    expect(agentCli(procs[0].command)).toBe("claude")
    expect(agentCli("node /opt/lib/codex/bin/codex.js app-server")).toBe("codex")
    expect(agentCli("/usr/bin/vim claude.md")).toBeNull()
    expect(procName(procs[1].command)).toBe("Google Chrome Helper")
  })
  it("a claude is parentless only when init or launchd adopted it", () => {
    const procs = parsePs([
      "1 0 10 0 0:01 9:00 /sbin/launchd",
      "200 1 10 0 0:01 9:00 claude -p",
      "300 999 10 0 0:01 9:00 claude -p",
      "999 1 10 0 0:01 9:00 node dist/cli.js daemon",
      "400 1 10 0 0:01 9:00 /usr/bin/python3 x.py",
    ].join("\n"))
    expect(parentless(procs).map((p) => p.pid)).toEqual([200])
  })
  it("writes one sensor line and the freed line", () => {
    expect(freedLine({ action: "npm cache cleared", what: "/h/.npm/_cacache", freedMB: 812 })).toBe("[self-care] npm cache cleared: /h/.npm/_cacache, freed 812 MB")
    const line = readingLine({ res: sample(1100), topMemory: [{ name: "Chrome", pid: 1, mb: 2100 }], topCpu: [], worstStallMs: 3200, runFiles: 18, dbMB: 900, walMB: 40, leftovers: [], strayOthers: 1 })
    expect(line).toContain("[self-care] disk 1100 MB free")
    expect(line).toContain("worst stall 3.2s")
    expect(line).toContain("top memory Chrome 2100 MB")
    expect(line).toContain("leftover claude/codex 0 (+1 not AgentX's)")
  })
})

describe("self-care safe fixes", () => {
  it("the tick never fixes low disk on its own: the sensor emits, the owner asks (Anis 2026-12-09)", async () => {
    mkdirSync(join(paths.home, ".npm", "_cacache"), { recursive: true })
    const d = deps({ disk: [1000] })
    await new SelfCare(settings(), paths, d).tick()
    expect(d.runs).toEqual([])
    expect(existsSync(join(root, "rel/agentx-release-a"))).toBe(true)
  })
  it("fixDisk: caches cleared and old releases deleted, kept the last 2", async () => {
    mkdirSync(join(paths.home, ".npm", "_cacache"), { recursive: true })
    const d = deps({ disk: [4383, 9000] })
    const out = await new SelfCare(settings(), paths, d).fixDisk()
    const freed = out.freed
    expect(out.beforeMB).toBe(4383)
    expect(out.afterMB).toBe(9000)
    expect(d.runs).toContain("npm cache clean --force")
    expect(d.runs).toContain("pnpm store path")
    expect(freed.map((f) => f.action)).toEqual(expect.arrayContaining(["npm cache cleared", "releases deleted"]))
    expect(existsSync(join(root, "rel/agentx-release-d"))).toBe(true)
    expect(existsSync(join(root, "rel/agentx-release-c"))).toBe(true)
    expect(existsSync(join(root, "rel/agentx-release-b"))).toBe(false)
    expect(existsSync(join(root, "rel/agentx-release-a"))).toBe(false)
    expect(d.lines.some((l) => l.startsWith("[self-care] releases deleted: 2 beside"))).toBe(true)
  })
  it("plenty of disk: caches and releases left alone", async () => {
    mkdirSync(join(paths.home, ".npm", "_cacache"), { recursive: true })
    const d = deps({ disk: [50_000] })
    await new SelfCare(settings(), paths, d).tick()
    expect(d.runs).toEqual([])
    expect(existsSync(join(root, "rel/agentx-release-a"))).toBe(true)
  })
  it("a release a running process names is kept", async () => {
    const d = deps({ disk: [1000], inUseText: () => `node ${join(root, "rel/agentx-release-a")}/dist/cli.js` })
    await new SelfCare(settings(), paths, d).fixDisk()
    expect(existsSync(join(root, "rel/agentx-release-a"))).toBe(true)
    expect(existsSync(join(root, "rel/agentx-release-b"))).toBe(false)
  })
  it("a log over 100 MB keeps its last 10 MB in .1 and starts empty", async () => {
    const f = join(root, "logs", "daemon-stderr.log")
    const buf = Buffer.alloc(101 * MB, "a")
    buf.write("THE-END", buf.length - 7)
    writeFileSync(f, buf)
    writeFileSync(join(root, "logs", "small.log"), "x")
    const d = deps()
    const freed = await new SelfCare(settings(), paths, d).tick()
    expect(statSync(f).size).toBe(0)
    expect(statSync(`${f}.1`).size).toBe(10 * MB)
    expect(readFileSync(`${f}.1`, "utf-8").endsWith("THE-END")).toBe(true)
    expect(statSync(join(root, "logs", "small.log")).size).toBe(1)
    expect(freed).toEqual([{ action: "log rotated", what: f, freedMB: 91 }])
  })
  it("deletes agentx-* scratch older than a day, not newer, not others, not in use", async () => {
    const t = join(paths.tmpDir)
    for (const n of ["agentx-old-a1B2c3", "agentx-new-a1B2c3", "agentx-used-a1B2c3", "other-old"]) mkdirSync(join(t, n))
    const old = Date.now() / 1000 - 2 * 86400
    for (const n of ["agentx-old-a1B2c3", "agentx-used-a1B2c3", "other-old"]) utimesSync(join(t, n), old, old)
    const d = deps({ inUseText: () => `chrome --user-data-dir=${join(t, "agentx-used-a1B2c3")}` })
    const freed = await new SelfCare(settings(), paths, d).tick()
    expect(existsSync(join(t, "agentx-old-a1B2c3"))).toBe(false)
    expect(existsSync(join(t, "agentx-new-a1B2c3"))).toBe(true)
    expect(existsSync(join(t, "agentx-used-a1B2c3"))).toBe(true)
    expect(existsSync(join(t, "other-old"))).toBe(true)
    expect(freed.find((f) => f.action === "scratch deleted")?.what).toMatch(/^1 agentx-\*/)
  })
  it("keeps the daemon pid file, a git checkout and the teach Chrome profile, however old", async () => {
    const t = paths.tmpDir
    writeFileSync(join(t, "agentx-daemon.pid"), "123")
    mkdirSync(join(t, "agentx-wt-a1B2c3", ".git"), { recursive: true })
    mkdirSync(join(t, "agentx-teach-chrome"))
    mkdirSync(join(t, "agentx-fixed-name"))
    const old = Date.now() / 1000 - 30 * 86400
    for (const n of ["agentx-daemon.pid", "agentx-wt-a1B2c3", "agentx-teach-chrome", "agentx-fixed-name"]) utimesSync(join(t, n), old, old)
    const freed = await new SelfCare(settings(), paths, deps()).tick()
    for (const n of ["agentx-daemon.pid", "agentx-wt-a1B2c3", "agentx-teach-chrome", "agentx-fixed-name"]) expect(existsSync(join(t, n))).toBe(true)
    expect(freed.find((f) => f.action === "scratch deleted")).toBeUndefined()
  })
  it("knows a mkdtemp scratch name", () => {
    expect(isScratchName("agentx-codex-Xy12Zq")).toBe(true)
    expect(isScratchName("agentx-spec-2914-Xy12Zq")).toBe(true)
    expect(isScratchName("agentx-teach-chrome")).toBe(false)
    expect(isScratchName("agentx-daemon.pid")).toBe(false)
    expect(isScratchName("agentx-old")).toBe(false)
  })
  it("stops only AgentX's own parentless claude/codex idle for 30 min", async () => {
    let now = 1_000_000
    const ps = [
      "200 1 300000 0 0:04.00 45:00 claude -p",          // AgentX's, parentless, idle → stopped
      "201 1 300000 0 0:04.00 45:00 claude -p",          // a person's (no AGENTX_AGENT_ID) → kept
      "202 777 300000 0 0:04.00 45:00 claude -p",        // has a parent (the daemon) → kept
      "203 1 300000 0 0:04.00 10:00 codex app-server",   // too young → kept
      "777 1 90000 1.0 1:00.00 2:00:00 node dist/cli.js daemon",
    ].join("\n")
    const d = deps({ ps: async () => ps, isAgentx: async (pid) => pid !== 201, now: () => now })
    const sc = new SelfCare(settings(), paths, d)
    await sc.tick()
    expect(d.killed).toEqual([])        // CPU not yet seen flat for 30 min
    now += 31 * 60_000
    const freed = await sc.tick()
    expect(d.killed).toEqual([200])
    expect(freed.find((f) => f.action === "leftover stopped")?.what).toContain("claude pid 200")
    expect(sc.latest?.strayOthers).toBe(1)
  })
  it("a leftover that used CPU since the last tick is not idle", async () => {
    let now = 1_000_000, cpu = "0:04.00"
    const d = deps({ ps: async () => `200 1 300000 0 ${cpu} 45:00 claude -p`, now: () => now })
    const sc = new SelfCare(settings(), paths, d)
    await sc.tick()
    now += 20 * 60_000; cpu = "0:09.00"
    await sc.tick()
    now += 20 * 60_000
    await sc.tick()
    expect(d.killed).toEqual([])
  })
  it("off: no read, no fix", async () => {
    const d = deps({ disk: [100] })
    expect(await new SelfCare(() => ({ enabled: false, intervalMinutes: 5, lowDiskMB: 5120 }), paths, d).tick()).toEqual([])
    expect(d.lines).toEqual([])
  })
})
