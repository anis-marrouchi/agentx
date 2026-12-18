// --- Session logs read once, then only what was appended (#3138) ---
//
// The Hub's Flow tab asks for a live run's flow every 4 s, and a run with
// no session id yet searches every log its workspace wrote since the start.
// Reading and parsing those files on each poll would block the daemon, so
// the parsed lines are kept per file and checked by inode, size and mtime:
// an unchanged file costs one stat, a growing one (the live session) reads
// only the bytes added since the last poll. Claude Code only appends to a
// session log; any other change (smaller, other inode) reads it again.
// Bounded by total file bytes; the oldest-used file is dropped first.

import { closeSync, openSync, readSync, statSync } from "fs"

type Line = Record<string, any>

interface Entry {
  ino: number
  size: number
  mtimeMs: number
  /** Parsed whole lines. */
  lines: Line[]
  /** Bytes after the last newline: a line still being written. */
  tail: Buffer
}

/** Total size of the files kept parsed. */
export const LOG_CACHE_MAX_BYTES = 64 * 1024 * 1024
const NL = 0x0a
const cache = new Map<string, Entry>()

function parseInto(out: Line[], buf: Buffer): Buffer {
  const cut = buf.lastIndexOf(NL)
  if (cut < 0) return buf
  // 0x0a never occurs inside a multi-byte UTF-8 character, so cutting at
  // a newline byte never splits one.
  for (const l of buf.subarray(0, cut).toString("utf8").split("\n")) {
    if (!l.trim()) continue
    try { out.push(JSON.parse(l)) } catch { /* not JSON: skipped, as parseLines does */ }
  }
  return Buffer.from(buf.subarray(cut + 1))
}

function readRange(path: string, from: number, to: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, to - from))
  if (!buf.length) return buf
  const fd = openSync(path, "r")
  try {
    let got = 0
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, from + got)
      if (n === 0) break
      got += n
    }
    return got === buf.length ? buf : buf.subarray(0, got)
  } finally {
    closeSync(fd)
  }
}

function withTail(e: Entry): Line[] {
  if (!e.tail.length) return e.lines
  // A last line with no newline yet: counted when it is whole JSON.
  try { return [...e.lines, JSON.parse(e.tail.toString("utf8"))] } catch { return e.lines }
}

function evict(): void {
  let total = 0
  for (const e of cache.values()) total += e.size
  for (const [path, e] of cache) {
    if (total <= LOG_CACHE_MAX_BYTES) break
    cache.delete(path)
    total -= e.size
  }
}

/** The parsed lines of a session log, read again only where it changed. */
export function readLogLines(path: string): Line[] {
  const st = statSync(path)
  const old = cache.get(path)
  let e: Entry
  if (old && old.ino === st.ino && old.size === st.size && old.mtimeMs === st.mtimeMs) {
    e = old
  } else if (old && old.ino === st.ino && st.size > old.size) {
    const lines = old.lines
    const tail = parseInto(lines, Buffer.concat([old.tail, readRange(path, old.size, st.size)]))
    e = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, lines, tail }
  } else {
    const lines: Line[] = []
    const tail = parseInto(lines, readRange(path, 0, st.size))
    e = { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, lines, tail }
  }
  // Most recently used last, so eviction drops the oldest first.
  cache.delete(path)
  if (e.size <= LOG_CACHE_MAX_BYTES) { cache.set(path, e); evict() }
  return withTail(e)
}

/** For tests. */
export function clearLogCache(): void { cache.clear() }
export function logCacheSize(): number { return cache.size }
