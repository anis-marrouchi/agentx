// --- Self-care archive: old agent conversations go to a place you own (#2914 PR 2) ---
//
// The claude and codex session files (~/.claude/projects, ~/.codex/sessions)
// older than `olderThanDays` are packed into one `agentx-sessions-<date>.tar.gz`,
// sent to the destination (another machine over ssh, or a folder), and checked
// by sha256 there. Only when the checksum matches are the local files
// removed. Each archive is listed in <dataDir>/archive/index.json, so
// `agentx archive restore <date>` brings it back (files that exist are kept).
//
// Never touched: the memory folders (`memory/`), files changed since the
// list was made, anything outside the two session folders.

import { spawn } from "child_process"
import { createHash } from "crypto"
import { createReadStream, createWriteStream } from "fs"
import { cp, copyFile, mkdir, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from "fs/promises"
import { dirname, join, relative } from "path"
import { pipeline } from "stream/promises"
import type { Freed } from "@/daemon/self-care"

export type ArchiveDestination =
  | { kind: "ssh"; host: string; path: string }
  | { kind: "folder"; path: string }

export interface ArchiveSettings {
  /** card: suggest it, act on a tap; auto: do it when disk is low; off. */
  mode: "card" | "auto" | "off"
  olderThanDays: number
  destination?: ArchiveDestination
}

export interface ArchiveEntry {
  date: string
  name: string
  createdAt: string
  destination: string
  sha256: string
  files: number
  sourceMB: number
  archiveMB: number
}

export interface ArchivePaths { home: string; dataDir: string }

const MB = 1024 * 1024

/** The session folders, relative to home. */
export const SESSION_ROOTS = [join(".claude", "projects"), join(".codex", "sessions")]

export function destinationLabel(d: ArchiveDestination): string {
  return d.kind === "ssh" ? `ssh ${d.host}:${d.path}` : `folder ${d.path}`
}

/** A path for the remote shell: `~/` stays unquoted so it expands. */
export function remotePath(p: string): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  return p.startsWith("~/") ? `~/${q(p.slice(2))}` : q(p)
}

/** Run a command; stdin from a file and stdout to a file when given. */
function exec(cmd: string, args: string[], io: { stdinFile?: string; stdoutFile?: string } = {}): Promise<string> {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] })
    let out = "", err = ""
    if (io.stdoutFile) p.stdout.pipe(createWriteStream(io.stdoutFile))
    else p.stdout.on("data", (b) => { out += b })
    p.stderr.on("data", (b) => { err += b })
    if (io.stdinFile) createReadStream(io.stdinFile).on("error", rej).pipe(p.stdin)
    else p.stdin.end()
    p.on("error", rej)
    p.on("close", (code) => code === 0 ? res(out) : rej(new Error(`${cmd} exited ${code}: ${err.trim().slice(0, 300)}`)))
  })
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256")
  await pipeline(createReadStream(path), h)
  return h.digest("hex")
}

/** Session files older than the cutoff, relative to home. memory/ is skipped. */
export async function collectOld(home: string, olderThanDays: number, now = Date.now()): Promise<{ files: string[]; bytes: number }> {
  const cutoff = now - olderThanDays * 86400_000
  const files: string[] = []
  let bytes = 0
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== "memory") await walk(p); continue }
      if (!e.isFile() || e.name === ".DS_Store") continue
      const st = await stat(p).catch(() => null)
      if (st && st.mtimeMs < cutoff) { files.push(relative(home, p)); bytes += st.size }
    }
  }
  for (const r of SESSION_ROOTS) await walk(join(home, r))
  return { files, bytes }
}

async function readIndex(dataDir: string): Promise<ArchiveEntry[]> {
  const raw = await readFile(join(dataDir, "archive", "index.json"), "utf-8").catch(() => "[]")
  try { return JSON.parse(raw) as ArchiveEntry[] } catch { throw new Error(`archive index at ${join(dataDir, "archive", "index.json")} is not valid JSON`) }
}

export function listArchives(dataDir: string): Promise<ArchiveEntry[]> { return readIndex(dataDir) }

async function put(d: ArchiveDestination, local: string, name: string): Promise<string> {
  if (d.kind === "folder") {
    await mkdir(d.path, { recursive: true })
    await copyFile(local, join(d.path, name))
    return sha256File(join(d.path, name))
  }
  const target = `${d.path.replace(/\/+$/, "")}/${name}`
  await exec("ssh", [d.host, `mkdir -p ${remotePath(d.path)} && cat > ${remotePath(target)}`], { stdinFile: local })
  const out = await exec("ssh", [d.host, `shasum -a 256 ${remotePath(target)} 2>/dev/null || sha256sum ${remotePath(target)}`])
  return out.trim().split(/\s+/)[0] ?? ""
}

async function getArchive(d: ArchiveDestination, name: string, local: string): Promise<void> {
  if (d.kind === "folder") return copyFile(join(d.path, name), local)
  await exec("ssh", [d.host, `cat ${remotePath(`${d.path.replace(/\/+$/, "")}/${name}`)}`], { stdoutFile: local })
}

/** Write, read back and remove a small file at the destination. */
export async function testDestination(d: ArchiveDestination, dataDir: string): Promise<string> {
  const dir = join(dataDir, "archive", "staging")
  await mkdir(dir, { recursive: true })
  const probe = join(dir, ".agentx-archive-test")
  await writeFile(probe, `agentx archive test ${new Date().toISOString()}\n`)
  try {
    const want = await sha256File(probe)
    const got = await put(d, probe, ".agentx-archive-test")
    if (got !== want) throw new Error(`checksum at ${destinationLabel(d)} does not match`)
    if (d.kind === "folder") await unlink(join(d.path, ".agentx-archive-test"))
    else await exec("ssh", [d.host, `rm -f ${remotePath(`${d.path.replace(/\/+$/, "")}/.agentx-archive-test`)}`])
    return `${destinationLabel(d)} works: wrote, checked and removed a test file`
  } finally { await rm(probe, { force: true }) }
}

/** Remove the folders left empty under the session roots, deepest first. */
async function pruneEmptyDirs(home: string, files: string[]): Promise<void> {
  const dirs = [...new Set(files.map((f) => dirname(join(home, f))))].sort((a, b) => b.length - a.length)
  const roots = new Set(SESSION_ROOTS.map((r) => join(home, r)))
  for (let d of dirs) {
    while (!roots.has(d) && d.startsWith(home)) {
      try { await rmdir(d) } catch { break } // not empty, or gone
      d = dirname(d)
    }
  }
}

/** Pack, send, check, then remove the local files. One run at a time per data folder. */
export async function runArchive(s: ArchiveSettings, p: ArchivePaths, now = Date.now()): Promise<Freed[]> {
  if (s.mode === "off") throw new Error("archiving is off (selfCare.archive.mode)")
  const d = s.destination
  if (!d) throw new Error("no archive destination: set selfCare.archive.destination")
  const dir = join(p.dataDir, "archive")
  await mkdir(join(dir, "staging"), { recursive: true })
  const lock = join(dir, "run.lock")
  try { await writeFile(lock, String(process.pid), { flag: "wx" }) } catch {
    const age = now - ((await stat(lock).catch(() => null))?.mtimeMs ?? now)
    if (age < 6 * 3600_000) throw new Error(`another archive run holds ${lock}`)
    await writeFile(lock, String(process.pid))
  }
  const list = join(dir, "staging", "files.txt")
  let tarPath = ""
  try {
    const { files, bytes } = await collectOld(p.home, s.olderThanDays, now)
    if (!files.length) return []
    const index = await readIndex(p.dataDir)
    const date = new Date(now).toISOString().slice(0, 10)
    const same = index.filter((e) => e.date === date).length
    const name = `agentx-sessions-${date}${same ? `-${same + 1}` : ""}.tar.gz`
    tarPath = join(dir, "staging", name)
    await writeFile(list, files.join("\n") + "\n")
    await exec("tar", ["-czf", tarPath, "-C", p.home, "-T", list])
    const sha = await sha256File(tarPath)
    const remoteSha = await put(d, tarPath, name)
    if (remoteSha !== sha) throw new Error(`checksum at ${destinationLabel(d)} does not match (${remoteSha || "none"} vs ${sha}); nothing removed`)
    const archiveMB = Math.round((await stat(tarPath)).size / MB)
    index.push({ date, name, createdAt: new Date(now).toISOString(), destination: destinationLabel(d), sha256: sha, files: files.length, sourceMB: Math.round(bytes / MB), archiveMB })
    await writeFile(join(dir, "index.json"), JSON.stringify(index, null, 2) + "\n")
    // Only now, and only files not written since the list was made.
    const cutoff = now - s.olderThanDays * 86400_000
    let freed = 0
    for (const f of files) {
      const st = await stat(join(p.home, f)).catch(() => null)
      if (!st || st.mtimeMs >= cutoff) continue
      await unlink(join(p.home, f))
      freed += st.size
    }
    await pruneEmptyDirs(p.home, files)
    return [{ action: "sessions archived", what: `${files.length} files older than ${s.olderThanDays} days to ${destinationLabel(d)} as ${name}`, freedMB: Math.round(freed / MB) }]
  } finally {
    await rm(list, { force: true })
    if (tarPath) await rm(tarPath, { force: true })
    await rm(lock, { force: true })
  }
}

/** Bring back every archive of a date. Files that exist locally are kept. */
export async function restoreArchive(date: string, s: ArchiveSettings, p: ArchivePaths): Promise<{ name: string; files: number }[]> {
  const entries = (await readIndex(p.dataDir)).filter((e) => e.date === date)
  if (!entries.length) throw new Error(`no archive for ${date} in ${join(p.dataDir, "archive", "index.json")}`)
  if (!s.destination) throw new Error("no archive destination: set selfCare.archive.destination")
  const out: { name: string; files: number }[] = []
  for (const e of entries) {
    if (e.destination !== destinationLabel(s.destination)) throw new Error(`${e.name} is at ${e.destination}, not at the configured ${destinationLabel(s.destination)}`)
    const staging = join(p.dataDir, "archive", "staging")
    const local = join(staging, e.name)
    const unpack = join(staging, `restore-${e.name}`)
    await mkdir(unpack, { recursive: true })
    try {
      await getArchive(s.destination, e.name, local)
      const sha = await sha256File(local)
      if (sha !== e.sha256) throw new Error(`${e.name}: checksum ${sha} does not match the index (${e.sha256}); nothing restored`)
      await exec("tar", ["-xzf", local, "-C", unpack])
      // New file times on purpose: a restored file is not archived again at once.
      await cp(unpack, p.home, { recursive: true, force: false, errorOnExist: false })
      out.push({ name: e.name, files: e.files })
    } finally {
      await rm(local, { force: true })
      await rm(unpack, { recursive: true, force: true })
    }
  }
  return out
}
