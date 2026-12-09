// --- Self-care archive: old agent conversations go to a place you own (#2914 PR 2) ---
//
// The claude and codex session files (~/.claude/projects, ~/.codex/sessions)
// older than `olderThanDays` are packed into one `agentx-sessions-<date>.tar.gz`,
// streamed to the destination (another machine over ssh, or a folder) while
// it is hashed, so no copy is written on this disk, which is already low when
// this runs (#3021 review), and checked by sha256 there. Only when the checksum matches are the local files
// removed. Each archive is listed in <dataDir>/archive/index.json, so
// `agentx archive restore <date>` brings it back (files that exist are kept).
//
// Never touched: the memory folders (`memory/`), files changed since the
// list was made, anything outside the two session folders.

import { spawn, type ChildProcess } from "child_process"
import { createHash } from "crypto"
import { createReadStream, createWriteStream } from "fs"
import { cp, copyFile, mkdir, readdir, readFile, rm, rmdir, stat, unlink, writeFile } from "fs/promises"
import { dirname, join, relative } from "path"
import { Readable, Transform } from "stream"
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

/** Resolves when the process exits 0; the error names its stderr. */
function exited(p: ChildProcess, cmd: string, stderr: () => string): Promise<void> {
  return new Promise((res, rej) => {
    p.on("error", rej)
    p.on("close", (code) => code === 0 ? res() : rej(new Error(`${cmd} exited ${code}: ${stderr().trim().slice(0, 300)}`)))
  })
}

/** Run a command; stdout to a file when given. With a file, resolves only
 *  once the file is fully written, not just when the process closes. */
export async function exec(cmd: string, args: string[], stdoutFile?: string): Promise<string> {
  const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] })
  let out = "", err = ""
  p.stderr!.on("data", (b) => { err += b })
  const written = stdoutFile ? pipeline(p.stdout!, createWriteStream(stdoutFile)) : Promise.resolve()
  if (!stdoutFile) p.stdout!.on("data", (b) => { out += b })
  await Promise.all([exited(p, cmd, () => err), written])
  return out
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

/** Write a stream to `name` at the destination. Nothing is kept locally. */
async function send(d: ArchiveDestination, name: string, src: Readable): Promise<void> {
  if (d.kind === "folder") {
    await mkdir(d.path, { recursive: true })
    return pipeline(src, createWriteStream(join(d.path, name)))
  }
  const target = `${d.path.replace(/\/+$/, "")}/${name}`
  const p = spawn("ssh", [d.host, `mkdir -p ${remotePath(d.path)} && cat > ${remotePath(target)}`], { stdio: ["pipe", "ignore", "pipe"] })
  let err = ""
  p.stderr!.on("data", (b) => { err += b })
  await Promise.all([pipeline(src, p.stdin!), exited(p, "ssh", () => err)])
}

/** The sha256 of `name` as read back at the destination. */
async function destinationSha(d: ArchiveDestination, name: string): Promise<string> {
  if (d.kind === "folder") return sha256File(join(d.path, name))
  const target = remotePath(`${d.path.replace(/\/+$/, "")}/${name}`)
  const out = await exec("ssh", [d.host, `shasum -a 256 ${target} 2>/dev/null || sha256sum ${target}`])
  return out.trim().split(/\s+/)[0] ?? ""
}

/** `tar -cz` of the listed files (list on stdin), streamed to the destination
 *  and hashed on the way. No archive and no list file touch this disk. */
async function packTo(d: ArchiveDestination, name: string, home: string, files: string[]): Promise<{ sha: string; bytes: number }> {
  const tar = spawn("tar", ["-czf", "-", "-C", home, "-T", "-"], { stdio: ["pipe", "pipe", "pipe"] })
  let err = ""
  tar.stderr!.on("data", (b) => { err += b })
  tar.stdin!.on("error", (e) => { err += ` stdin: ${e.message}` }) // tar died early; its exit code reports it
  const done = exited(tar, "tar", () => err)
  tar.stdin!.end(files.join("\n") + "\n")
  const h = createHash("sha256")
  let bytes = 0
  const hashing = new Transform({ transform(chunk: Buffer, _enc, cb) { h.update(chunk); bytes += chunk.length; cb(null, chunk) } })
  try {
    await Promise.all([send(d, name, tar.stdout!.pipe(hashing)), done])
  } catch (e) {
    tar.kill()
    throw e
  }
  return { sha: h.digest("hex"), bytes }
}

async function getArchive(d: ArchiveDestination, name: string, local: string): Promise<void> {
  if (d.kind === "folder") return copyFile(join(d.path, name), local)
  await exec("ssh", [d.host, `cat ${remotePath(`${d.path.replace(/\/+$/, "")}/${name}`)}`], local)
}

/** Write, read back and remove a small file at the destination. */
export async function testDestination(d: ArchiveDestination): Promise<string> {
  const name = ".agentx-archive-test"
  const body = Buffer.from(`agentx archive test ${new Date().toISOString()}\n`)
  await send(d, name, Readable.from([body]))
  if (await destinationSha(d, name) !== createHash("sha256").update(body).digest("hex")) throw new Error(`checksum at ${destinationLabel(d)} does not match`)
  if (d.kind === "folder") await unlink(join(d.path, name))
  else await exec("ssh", [d.host, `rm -f ${remotePath(`${d.path.replace(/\/+$/, "")}/${name}`)}`])
  return `${destinationLabel(d)} works: wrote, checked and removed a test file`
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
  await mkdir(dir, { recursive: true })
  const lock = join(dir, "run.lock")
  try { await writeFile(lock, String(process.pid), { flag: "wx" }) } catch {
    const age = now - ((await stat(lock).catch(() => null))?.mtimeMs ?? now)
    if (age < 6 * 3600_000) throw new Error(`another archive run holds ${lock}`)
    await writeFile(lock, String(process.pid))
  }
  try {
    const { files, bytes } = await collectOld(p.home, s.olderThanDays, now)
    if (!files.length) return []
    const index = await readIndex(p.dataDir)
    const date = new Date(now).toISOString().slice(0, 10)
    const same = index.filter((e) => e.date === date).length
    const name = `agentx-sessions-${date}${same ? `-${same + 1}` : ""}.tar.gz`
    const { sha, bytes: sent } = await packTo(d, name, p.home, files)
    const remoteSha = await destinationSha(d, name)
    if (remoteSha !== sha) throw new Error(`checksum at ${destinationLabel(d)} does not match (${remoteSha || "none"} vs ${sha}); nothing removed`)
    const archiveMB = Math.round(sent / MB)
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
