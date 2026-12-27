// --- Self-care: the daemon senses its machine and does the safe fixes (#2914) ---
//
// Every 5 minutes: free disk, memory and swap, load, the top processes,
// main-thread stalls, workflow run files, database size and leftover
// claude/codex processes. One `[self-care]` line says what it read.
// Every minute while swap is over the admission gate's limit: one more line
// with the processes holding the memory (#3846), so a hang leaves a proof.
//
// Safe fixes run on their own, each logged as
// `[self-care] <action>: <what>, freed <N> MB`:
// - always: logs over 100 MB are cut to their last 10 MB (kept in <log>.1),
//   AgentX's own `mkdtemp` scratch folders (`agentx-<name>-XXXXXX`) in the
//   temp folder older than a day are deleted (files, git checkouts and the
//   teach Chrome profile are kept), and AgentX's own claude/codex processes left without a parent
//   (no task can read them) and idle for 30 min are stopped;
// - not on its own any more (the owner 2026-12-09, sensors only emit): low disk
//   is sent as machine.disk_low by the sensor loop (src/incidents), and its
//   owner runs `agentx self-care fix disk` (fixDisk below): the npm and pnpm
//   caches are cleared and release folders beyond the last 2 are deleted. Still low after that: with
//   `archive.mode` "auto" old conversations go to the archive destination
//   (self-care-archive.ts); with "card" a suggestion line names what an
//   archive would free (the card in PR 3 offers it).
//
// Never touched: key or token files, the live database, the user's files,
// other apps' processes. A folder or file a running process names is kept.
// Commands run async, except the in-use check (inUseText, a sync `ps` read
// once per scratch pass and once per release before its delete, so a run
// that just started on a folder is seen).

import { execFile } from "child_process"
import { existsSync } from "fs"
import { open, readdir, readFile, rename, rm, stat, truncate, writeFile } from "fs/promises"
import { homedir, platform, tmpdir } from "os"
import { basename, dirname, join } from "path"
import { readDiskIoMB, readMemByPid, type ResourceSample } from "@/native/resources"
import { choosePrune, inUseText, listReleaseFolders, textNamesDir } from "@/daemon/upgrade-prune"
import { ProgramWatch, programOf, findingsText, type ProgramProc } from "@/incidents/program-memory"
import { collectOld, runArchive, type ArchiveSettings } from "@/daemon/self-care-archive"

export interface SelfCareSettings {
  enabled: boolean
  intervalMinutes: number
  /** Under this much free disk the caches and old releases go. */
  lowDiskMB: number
  /** Footprint limit per AgentX program, MB (program-memory.ts). */
  programLimitsMB?: Partial<Record<import("@/incidents/program-memory").Program, number>>
  archive?: ArchiveSettings
}

export const LOG_MAX_MB = 100
export const LOG_KEEP_MB = 10
export const TMP_MAX_AGE_MS = 24 * 3600_000

/** Fixed-name AgentX folders in the temp folder that are not scratch. */
const TMP_KEEP = new Set(["agentx-teach-chrome"])

/** A `mkdtemp("agentx-<name>-")` name: the 6-character random suffix. */
export function isScratchName(n: string): boolean {
  return !TMP_KEEP.has(n) && /^agentx-[A-Za-z0-9_.-]+-[A-Za-z0-9]{6}$/.test(n)
}
export const LEFTOVER_IDLE_MS = 30 * 60_000
export const KEEP_RELEASES = 2
const MB = 1024 * 1024

export interface Proc {
  pid: number
  ppid: number
  rssMB: number
  cpuPct: number
  /** CPU time used so far, seconds. */
  cpuSec: number
  ageSec: number
  command: string
}

/** "[dd-][hh:]mm:ss[.cc]" (ps etime and time, macOS and Linux) → seconds. */
export function parseDuration(s: string): number {
  const [d, rest] = s.includes("-") ? s.split("-") : ["0", s]
  const parts = rest.split(":").map(Number)
  if (parts.some((n) => !Number.isFinite(n))) return 0
  const sec = parts.reduce((acc, n) => acc * 60 + n, 0)
  return Number(d) * 86400 + sec
}

/** Lines of `ps -axo pid=,ppid=,rss=,pcpu=,time=,etime=,command=`. */
export function parsePs(out: string): Proc[] {
  const procs: Proc[] = []
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(.+)$/)
    if (!m) continue
    procs.push({
      pid: Number(m[1]), ppid: Number(m[2]), rssMB: Math.round(Number(m[3]) / 1024),
      cpuPct: Number(m[4]), cpuSec: parseDuration(m[5]), ageSec: parseDuration(m[6]), command: m[7],
    })
  }
  return procs
}

/** "claude" or "codex" when the process is one of those CLIs (run directly
 *  or as a node script), else null. */
export function agentCli(command: string): "claude" | "codex" | null {
  for (const tok of command.split(/\s+/).slice(0, 2)) {
    const name = basename(tok).replace(/\.(c?js|mjs)$/, "")
    if (name === "claude" || name === "codex") return name
  }
  return null
}

/** A short name for a process: the app name on macOS, else the binary. */
export function procName(command: string): string {
  const app = command.match(/\/([^/]+)\.app\//)?.[1]
  if (app) return command.includes("Helper") ? `${app} Helper` : app
  return basename(command.split(/\s+/)[0]) || command.slice(0, 40)
}

export interface SelfCareReading {
  res: ResourceSample
  topMemory: { name: string; pid: number; mb: number }[]
  topCpu: { name: string; pid: number; pct: number }[]
  worstStallMs: number
  runFiles: number | null
  dbMB: number | null
  walMB: number | null
  /** AgentX's own claude/codex left without a parent and idle 30 min. */
  leftovers: Proc[]
  /** Other parentless claude/codex not proved to be AgentX's: only reported. */
  strayOthers: number
  topFolders?: { path: string; mb: number }[]
}

export function readingLine(r: SelfCareReading): string {
  const res = r.res
  const parts = [
    `disk ${res.diskFreeMB ?? "?"} MB free`,
    `memory ${res.memAvailableMB}/${res.memTotalMB} MB available`,
    `swap ${res.swapUsedMB} MB used`,
    `load ${res.load1} (${res.cpuCount} cpu)`,
    `worst stall ${(r.worstStallMs / 1000).toFixed(1)}s`,
    `run files ${r.runFiles ?? "?"}`,
    `db ${r.dbMB ?? "?"} MB + wal ${r.walMB ?? "?"} MB`,
    `top memory ${r.topMemory.map((p) => `${p.name} ${p.mb} MB`).join(", ") || "-"}`,
    `top cpu ${r.topCpu.map((p) => `${p.name} ${p.pct}%`).join(", ") || "-"}`,
    `leftover claude/codex ${r.leftovers.length}${r.strayOthers ? ` (+${r.strayOthers} not AgentX's)` : ""}`,
  ]
  if (r.topFolders?.length) parts.push(`top folders ${r.topFolders.map((f) => `${f.path} ${f.mb} MB`).join(", ")}`)
  return `[self-care] ${parts.join("; ")}`
}

/** Leftovers: claude/codex whose parent is gone (the init process adopted
 *  them, so no task reads their output), alive for 30 min and with no CPU
 *  used for 30 min. Only those carrying AGENTX_AGENT_ID are AgentX's own. */
export function parentless(procs: ReadonlyArray<Proc>): Proc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]))
  return procs.filter((p) => {
    if (!agentCli(p.command)) return false
    if (p.ppid === 1) return true
    const parent = byPid.get(p.ppid)
    return !!parent && /(^|\/)(launchd|systemd|init)(\s|$)/.test(parent.command)
  })
}

/** Apple's Neural Engine model compiler: small in memory, but it can write
 *  gigabytes to disk (#3846). It runs as root, so its written bytes cannot be
 *  read from here; its CPU time shows when it compiles. */
const ANE_COMPILER = "ANECompilerService"
export const SNAPSHOT_EVERY_MS = 60_000

export interface SwapSnapshot {
  at: number
  res: ResourceSample
  limitMB: number
  /** "real" counts compressed and swapped memory; "rss" does not. */
  memoryKind: "real" | "rss"
  topMemory: { name: string; pid: number; mb: number }[]
  topCpu: { name: string; pid: number; pct: number }[]
  diskIoMB: number | null
  ane: Proc | null
}

/** One line; the changes are since `prev`, the snapshot before it. */
export function snapshotLine(s: SwapSnapshot, prev: SwapSnapshot | null): string {
  const signed = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}`
  const secs = prev ? Math.round((s.at - prev.at) / 1000) : 0
  const disk = s.res.diskFreeMB, prevDisk = prev?.res.diskFreeMB ?? null
  const parts = [
    `swap ${s.res.swapUsedMB} MB used, limit ${s.limitMB} MB${prev ? ` (${signed(s.res.swapUsedMB - prev.res.swapUsedMB)} MB in ${secs}s)` : ""}`,
    `disk ${disk ?? "?"} MB free${disk !== null && prevDisk !== null ? ` (${signed(disk - prevDisk)} MB)` : ""}`,
  ]
  if (s.diskIoMB !== null && prev?.diskIoMB != null) parts.push(`disk read+written ${Math.round(s.diskIoMB - prev.diskIoMB)} MB`)
  parts.push(
    `memory ${s.res.memAvailableMB}/${s.res.memTotalMB} MB available`,
    `top memory${s.memoryKind === "rss" ? " (rss)" : ""} ${s.topMemory.map((p) => `${p.name}[${p.pid}] ${p.mb} MB`).join(", ") || "-"}`,
    `top cpu ${s.topCpu.map((p) => `${p.name}[${p.pid}] ${p.pct}%`).join(", ") || "-"}`,
  )
  if (s.ane) {
    // A new pid started since the last snapshot, so all its CPU time is new.
    const before = prev?.ane?.pid === s.ane.pid ? prev.ane.cpuSec : 0
    parts.push(`${ANE_COMPILER}[${s.ane.pid}] ${s.ane.rssMB} MB rss, cpu ${s.ane.cpuSec.toFixed(1)}s${prev ? ` (+${(s.ane.cpuSec - before).toFixed(1)}s)` : ""}`)
  }
  return `[self-care] swap snapshot: ${parts.join("; ")}`
}

export interface Freed { action: string; what: string; freedMB: number }

export function freedLine(f: Freed): string {
  return `[self-care] ${f.action}: ${f.what}, freed ${f.freedMB} MB`
}

// --- Effects, injectable for tests ---

export interface SelfCareDeps {
  sample: () => Promise<ResourceSample>
  /** The admission gate's swap limit for this reading, MB. */
  swapLimitMB: (r: ResourceSample) => number
  /** Memory per pid with its swapped part; empty where the OS has no such reading. */
  memByPid: () => Promise<Map<number, number>>
  /** MB read and written since boot; null when unreadable. */
  diskIoMB: () => Promise<number | null>
  ps: () => Promise<string>
  /** Whether this process carries AGENTX_AGENT_ID (started by an AgentX daemon). */
  isAgentx: (pid: number) => Promise<boolean>
  kill: (pid: number) => void
  takeWorstStallMs: () => number
  run: (cmd: string, args: string[], timeoutMs?: number) => Promise<string | null>
  /** Size in MB (du), 0 when unreadable. */
  sizeMB: (path: string) => Promise<number>
  /** What running processes name right now (launchd files, links, ps). */
  inUseText: () => string
  now: () => number
  log: (line: string) => void
}

export interface SelfCarePaths {
  /** The daemon's data folder (.agentx): db, workflows/_runs, logs. */
  dataDir: string
  logDirs: string[]
  tmpDir: string
  /** The running release folder (holds dist/cli.js). */
  liveRelease: string
  home: string
}

function runCmd(cmd: string, args: string[], timeoutMs = 120_000): Promise<string | null> {
  return new Promise((res) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 16 * MB }, (err, stdout) => {
      // du exits non-zero on one unreadable folder but still prints the rest.
      if (err && !stdout) return res(null)
      res(String(stdout))
    })
  })
}

async function duMB(path: string): Promise<number> {
  const out = await runCmd("du", ["-sk", path])
  const kb = Number(out?.split(/\s/)[0])
  return Number.isFinite(kb) ? Math.round(kb / 1024) : 0
}

async function isAgentxProc(pid: number): Promise<boolean> {
  if (platform() === "linux") {
    const env = await readFile(`/proc/${pid}/environ`, "utf-8").catch(() => "")
    return env.split("\0").some((v) => v.startsWith("AGENTX_AGENT_ID="))
  }
  const out = await runCmd("ps", ["-wwE", "-p", String(pid), "-o", "command="], 5000)
  return /(^|\s)AGENTX_AGENT_ID=/.test(out ?? "")
}

export function realDeps(o: { sample: () => Promise<ResourceSample>; swapLimitMB: (r: ResourceSample) => number; takeWorstStallMs: () => number; log: (s: string) => void }): SelfCareDeps {
  return {
    sample: o.sample,
    swapLimitMB: o.swapLimitMB,
    memByPid: readMemByPid,
    diskIoMB: readDiskIoMB,
    takeWorstStallMs: o.takeWorstStallMs,
    log: o.log,
    ps: async () => (await runCmd("ps", ["-axww", "-o", "pid=,ppid=,rss=,pcpu=,time=,etime=,command="], 10_000)) ?? "",
    isAgentx: isAgentxProc,
    kill: (pid) => process.kill(pid, "SIGTERM"),
    run: runCmd,
    sizeMB: duMB,
    inUseText: () => inUseText(),
    now: Date.now,
  }
}

/** npm and pnpm beside the daemon's node, else on PATH. */
function toolBin(name: string): string {
  const beside = join(dirname(process.execPath), name)
  return existsSync(beside) ? beside : name
}

export class SelfCare {
  /** pid → CPU seconds and when they last changed. */
  private cpuSeen = new Map<number, { cpuSec: number; since: number }>()
  private lastFoldersAt = 0
  private lastFolders: { path: string; mb: number }[] = []
  private lastSuggestAt = 0
  private running = false
  private snapping = false
  private lastSnapshot: SwapSnapshot | null = null
  latest: SelfCareReading | null = null

  constructor(
    private readonly settings: () => SelfCareSettings,
    private readonly paths: SelfCarePaths,
    private readonly d: SelfCareDeps,
  ) {}

  /** One sensor read and the safe fixes. Never throws; never runs twice at once. */
  async tick(): Promise<Freed[]> {
    if (this.running || !this.settings().enabled) return []
    this.running = true
    try {
      const reading = await this.read()
      const freed: Freed[] = []
      freed.push(...await this.step("logs", () => this.rotateLogs()))
      freed.push(...await this.step("scratch", () => this.cleanTmp()))
      freed.push(...await this.step("leftovers", () => this.stopLeftovers(reading.leftovers)))
      // Low disk is not fixed here any more (the owner 2026-12-09): the sensor
      // loop (src/incidents) sends machine.disk_low and the owning agent
      // runs `agentx self-care fix disk`, which calls fixDisk().
      this.latest = reading
      this.d.log(readingLine(reading))
      return freed
    } catch (e) {
      this.d.log(`[self-care] tick failed: ${e instanceof Error ? e.message : String(e)}`)
      return []
    } finally {
      this.running = false
    }
  }

  /** While swap is over the gate's limit: one line naming the processes that
   *  hold the memory. Reads only. Apart from tick(), whose fixes can take
   *  minutes. Never throws; never runs twice at once. */
  async snapshot(): Promise<void> {
    if (this.snapping || !this.settings().enabled) return
    this.snapping = true
    try {
      const res = await this.d.sample()
      const limitMB = this.d.swapLimitMB(res)
      if (res.swapTotalMB <= 0 || res.swapUsedMB <= limitMB) { this.lastSnapshot = null; return }
      const [psOut, real, diskIoMB] = await Promise.all([this.d.ps(), this.d.memByPid(), this.d.diskIoMB()])
      const procs = parsePs(psOut)
      const memOf = (p: Proc) => real.size ? real.get(p.pid) ?? 0 : p.rssMB
      const snap: SwapSnapshot = {
        at: this.d.now(), res, limitMB,
        memoryKind: real.size ? "real" : "rss",
        topMemory: procs.map((p) => ({ name: procName(p.command), pid: p.pid, mb: memOf(p) })).sort((a, b) => b.mb - a.mb).slice(0, 8),
        topCpu: [...procs].sort((a, b) => b.cpuPct - a.cpuPct).slice(0, 5).map((p) => ({ name: procName(p.command), pid: p.pid, pct: p.cpuPct })),
        diskIoMB,
        ane: procs.find((p) => procName(p.command) === ANE_COMPILER) ?? null,
      }
      this.d.log(snapshotLine(snap, this.lastSnapshot))
      this.lastSnapshot = snap
    } catch (e) {
      this.d.log(`[self-care] swap snapshot failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      this.snapping = false
    }
  }

  private programWatch = new ProgramWatch()

  /** One reading of every AgentX program's footprint against its limit: the
   *  findings that held for 3 readings or grew steadily (program-memory.ts).
   *  null when the OS gives no footprint (then no limit is judged on RSS).
   *  A finding is logged with the top processes first: that is the snapshot. */
  async programs(): Promise<{ text: string; count: number } | null> {
    if (!this.settings().enabled) return null
    try {
      const [psOut, real] = await Promise.all([this.d.ps(), this.d.memByPid()])
      if (!real.size) return null
      const procs: ProgramProc[] = []
      for (const p of parsePs(psOut)) {
        const program = programOf(p.command, p.pid, process.pid)
        if (program) procs.push({ pid: p.pid, program, mb: real.get(p.pid) ?? 0, name: procName(p.command) })
      }
      const found = this.programWatch.observe(procs, this.settings().programLimitsMB)
      const text = findingsText(found)
      if (found.length) this.d.log(`[self-care] program memory: ${text}; all: ${procs.map((x) => `${x.program} ${x.name}[${x.pid}] ${x.mb} MB`).join(", ")}`)
      return { text, count: found.length }
    } catch (e) {
      this.d.log(`[self-care] program memory failed: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }

  /** The disk fixes, run when the owner of machine.disk_low asks
   *  (`agentx self-care fix disk`, POST /api/self-care/fix): the npm and
   *  pnpm caches, release folders beyond the last 2, then the archive
   *  (selfCare.archive) when free disk is still under `lowDiskMB`. Returns
   *  what was freed and free disk before and after. */
  async fixDisk(): Promise<{ beforeMB: number | null; afterMB: number | null; freed: Freed[]; topFolders?: { path: string; mb: number }[] }> {
    const before = await this.d.sample()
    const freed: Freed[] = []
    freed.push(...await this.step("caches", () => this.clearCaches()))
    freed.push(...await this.step("releases", () => this.pruneReleases()))
    let after = await this.d.sample()
    let topFolders: { path: string; mb: number }[] | undefined
    if (after.diskFreeMB !== null && after.diskFreeMB < this.settings().lowDiskMB) {
      topFolders = await this.topFolders()
      freed.push(...await this.step("archive", () => this.archive()))
      after = await this.d.sample()
    }
    return { beforeMB: before.diskFreeMB, afterMB: after.diskFreeMB, freed, ...(topFolders ? { topFolders } : {}) }
  }

  private async step(name: string, fn: () => Promise<Freed[]>): Promise<Freed[]> {
    try {
      const out = await fn()
      for (const f of out) this.d.log(freedLine(f))
      return out
    } catch (e) {
      this.d.log(`[self-care] ${name} stopped: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }

  async read(): Promise<SelfCareReading> {
    const now = this.d.now()
    const [res, psOut] = await Promise.all([this.d.sample(), this.d.ps()])
    const procs = parsePs(psOut)
    const named = procs.map((p) => ({ ...p, name: procName(p.command) }))
    // The footprint (swapped and compressed part included), not RSS: a
    // swapped-out worker reads a few MB of RSS and holds gigabytes (#3855).
    const real = await this.d.memByPid().catch(() => new Map<number, number>())
    const memOf = (p: Proc) => real.size ? real.get(p.pid) ?? 0 : p.rssMB
    const topMemory = [...named].sort((a, b) => memOf(b) - memOf(a)).slice(0, 5).map((p) => ({ name: p.name, pid: p.pid, mb: memOf(p) }))
    const topCpu = [...named].sort((a, b) => b.cpuPct - a.cpuPct).slice(0, 5).map((p) => ({ name: p.name, pid: p.pid, pct: p.cpuPct }))

    // CPU time per pid across ticks: idle = unchanged for 30 min.
    const seen = new Map<number, { cpuSec: number; since: number }>()
    for (const p of procs) {
      const prev = this.cpuSeen.get(p.pid)
      seen.set(p.pid, prev && prev.cpuSec === p.cpuSec ? prev : { cpuSec: p.cpuSec, since: now })
    }
    this.cpuSeen = seen

    const leftovers: Proc[] = []
    let strayOthers = 0
    for (const p of parentless(procs)) {
      if (p.pid === process.pid) continue
      const idleMs = now - (seen.get(p.pid)?.since ?? now)
      if (!(await this.d.isAgentx(p.pid))) { strayOthers++; continue }
      if (p.ageSec * 1000 >= LEFTOVER_IDLE_MS && idleMs >= LEFTOVER_IDLE_MS) leftovers.push(p)
    }

    const runsDir = join(this.paths.dataDir, "workflows", "_runs")
    const runFiles = await readdir(runsDir).then((f) => f.length, () => null)
    const sizeOf = (p: string) => stat(p).then((s) => Math.round(s.size / MB), () => null)
    const [dbMB, walMB] = await Promise.all([sizeOf(join(this.paths.dataDir, "db.sqlite")), sizeOf(join(this.paths.dataDir, "db.sqlite-wal"))])

    return { res, topMemory, topCpu, worstStallMs: this.d.takeWorstStallMs(), runFiles, dbMB, walMB, leftovers, strayOthers }
  }

  /** A log over 100 MB keeps its last 10 MB in <log>.1 and starts empty.
   *  Truncated in place, so a writer holding it open (launchd) carries on. */
  async rotateLogs(): Promise<Freed[]> {
    const out: Freed[] = []
    for (const dir of this.paths.logDirs) {
      const names = await readdir(dir).catch(() => [] as string[])
      for (const n of names) {
        if (!n.endsWith(".log")) continue
        const f = join(dir, n)
        const st = await stat(f).catch(() => null)
        if (!st?.isFile() || st.size <= LOG_MAX_MB * MB) continue
        const oldKept = await stat(`${f}.1`).then((s) => s.size, () => 0)
        const keep = LOG_KEEP_MB * MB
        const fh = await open(f, "r")
        try {
          const buf = Buffer.alloc(keep)
          const { bytesRead } = await fh.read(buf, 0, keep, st.size - keep)
          await writeFile(`${f}.1.tmp`, buf.subarray(0, bytesRead))
        } finally { await fh.close() }
        await rename(`${f}.1.tmp`, `${f}.1`)
        await truncate(f, 0)
        out.push({ action: "log rotated", what: f, freedMB: Math.round((st.size + oldKept - keep) / MB) })
      }
    }
    return out
  }

  /** AgentX's own scratch in the temp folder: `mkdtemp` folders shaped
   *  `agentx-<name>-XXXXXX`, older than a day and not named by a running
   *  process. Files (the daemon's pid file), git checkouts and fixed-name
   *  folders (the teach Chrome profile) are never touched. */
  async cleanTmp(): Promise<Freed[]> {
    const names = (await readdir(this.paths.tmpDir).catch(() => [] as string[])).filter(isScratchName)
    const old: string[] = []
    for (const n of names) {
      const p = join(this.paths.tmpDir, n)
      const st = await stat(p).catch(() => null)
      if (!st?.isDirectory() || existsSync(join(p, ".git"))) continue
      if (this.d.now() - st.mtimeMs > TMP_MAX_AGE_MS) old.push(p)
    }
    if (!old.length) return []
    const named = this.d.inUseText()
    let mb = 0, count = 0
    for (const p of old) {
      if (textNamesDir(named, p)) continue
      mb += await this.d.sizeMB(p)
      await rm(p, { recursive: true, force: true })
      count++
    }
    return count ? [{ action: "scratch deleted", what: `${count} agentx-* older than 1 day in ${this.paths.tmpDir}`, freedMB: mb }] : []
  }

  async stopLeftovers(leftovers: ReadonlyArray<Proc>): Promise<Freed[]> {
    const out: Freed[] = []
    for (const p of leftovers) {
      try {
        this.d.kill(p.pid)
        out.push({ action: "leftover stopped", what: `${agentCli(p.command)} pid ${p.pid}, no parent, idle ${Math.round(p.ageSec / 60)} min (memory)`, freedMB: p.rssMB })
      } catch { /* already gone */ }
    }
    return out
  }

  async clearCaches(): Promise<Freed[]> {
    const out: Freed[] = []
    const npmDir = join(this.paths.home, ".npm", "_cacache")
    if (existsSync(npmDir)) {
      const before = await this.d.sizeMB(npmDir)
      if ((await this.d.run(toolBin("npm"), ["cache", "clean", "--force"])) !== null) {
        out.push({ action: "npm cache cleared", what: npmDir, freedMB: Math.max(0, before - await this.d.sizeMB(npmDir)) })
      }
    }
    const pnpm = toolBin("pnpm")
    const store = (await this.d.run(pnpm, ["store", "path"], 30_000))?.trim()
    if (store && existsSync(store)) {
      const before = await this.d.sizeMB(store)
      if ((await this.d.run(pnpm, ["store", "prune"], 600_000)) !== null) {
        out.push({ action: "pnpm store pruned", what: store, freedMB: Math.max(0, before - await this.d.sizeMB(store)) })
      }
    }
    return out
  }

  /** Release folders beside the live one beyond the last 2, by the same
   *  rules as the upgrade (upgrade-prune.ts): a folder a launchd file, a
   *  link or a running process names is kept; a dev worktree is never one. */
  async pruneReleases(): Promise<Freed[]> {
    const live = this.paths.liveRelease
    const folders = listReleaseFolders(live)
    if (folders.length <= KEEP_RELEASES) return []
    const named = this.d.inUseText()
    const choice = choosePrune({ folders, live, rollback: live, keep: KEEP_RELEASES, inUse: (dir) => textNamesDir(named, dir) })
    let mb = 0
    const gone: string[] = []
    for (const dir of choice.prune) {
      // Checked again just before the delete: a run may have started on it.
      if (textNamesDir(this.d.inUseText(), dir)) continue
      mb += await this.d.sizeMB(dir)
      await rm(dir, { recursive: true, force: true })
      gone.push(basename(dir))
    }
    return gone.length ? [{ action: "releases deleted", what: `${gone.length} beside ${live} (kept ${KEEP_RELEASES})`, freedMB: mb }] : []
  }

  /** Disk still low after the fixes: archive on its own ("auto"), or say
   *  what an archive would free, at most once an hour ("card"). */
  private async archive(): Promise<Freed[]> {
    const a = this.settings().archive
    if (!a || a.mode === "off") return []
    const dirs = { home: this.paths.home, dataDir: this.paths.dataDir }
    if (a.mode === "auto" && a.destination) return runArchive(a, dirs, this.d.now())
    if (this.d.now() - this.lastSuggestAt < 3600_000) return []
    this.lastSuggestAt = this.d.now()
    const { files, bytes } = await collectOld(this.paths.home, a.olderThanDays, this.d.now())
    if (files.length) {
      this.d.log(`[self-care] suggest: archive ${files.length} conversation files older than ${a.olderThanDays} days (${Math.round(bytes / MB)} MB)${a.destination ? "" : "; no destination set (selfCare.archive.destination)"}`)
    }
    return []
  }

  /** The 5 biggest folders in the home folder, at most once an hour. */
  private async topFolders(): Promise<{ path: string; mb: number }[]> {
    if (this.d.now() - this.lastFoldersAt < 3600_000) return this.lastFolders
    this.lastFoldersAt = this.d.now()
    const out = await this.d.run("du", ["-x", "-k", "-d", "1", this.paths.home], 300_000)
    this.lastFolders = (out ?? "").split("\n")
      .map((l) => l.match(/^(\d+)\s+(.+)$/))
      .filter((m): m is RegExpMatchArray => !!m && m[2] !== this.paths.home)
      .map((m) => ({ path: m[2], mb: Math.round(Number(m[1]) / 1024) }))
      .sort((a, b) => b.mb - a.mb)
      .slice(0, 5)
    return this.lastFolders
  }
}

export interface SelfCareLoop { stop(): void; instance: SelfCare }

/** Start the 5-minute loop and the one-minute swap check. The first of each
 *  runs a minute after boot. */
export function startSelfCare(settings: () => SelfCareSettings, paths: SelfCarePaths, deps: SelfCareDeps): SelfCareLoop {
  const sc = new SelfCare(settings, paths, deps)
  let timer: NodeJS.Timeout | undefined
  const schedule = (ms: number) => {
    timer = setTimeout(async () => {
      await sc.tick()
      schedule(Math.max(1, settings().intervalMinutes) * 60_000)
    }, ms)
    timer.unref?.()
  }
  schedule(60_000)
  const snapTimer = setInterval(() => { void sc.snapshot() }, SNAPSHOT_EVERY_MS)
  snapTimer.unref?.()
  return { stop() { if (timer) clearTimeout(timer); clearInterval(snapTimer) }, instance: sc }
}

export function defaultPaths(cwd: string, liveRelease: string): SelfCarePaths {
  const dataDir = join(cwd, ".agentx")
  return {
    dataDir,
    logDirs: [join(homedir(), ".agentx", "logs"), join(dataDir, "logs")],
    tmpDir: tmpdir(),
    liveRelease,
    home: homedir(),
  }
}
