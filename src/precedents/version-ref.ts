import { createHash } from "crypto"
import { readFileSync } from "fs"
import { resolve } from "path"
import { normalizeHome } from "@/a2a/home"

// --- What names one exact version of a piece of work (#3727) ---
//
// The work item, a link to open, and a content hash. The hash is what makes
// it exact: a file edited after the yes has another hash, so it is another
// version. Shortened hashes are refused, two versions could share one.

export interface VersionRef {
  /** `owner/repo#12` or `group/project!12`, lower case. */
  work: string
  link: string
  /** A git commit (40 characters) or a file's SHA-256 (64), in hex. */
  hash: string
}

const LINK_MAX = 500
const WORK = /^[^\s/:]+(?:\/[^\s/:]+)+[#!]\d+$/
const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "")

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

export function parseWork(v: unknown): string | null {
  const work = normalizeHome(v)
  return work && WORK.test(work) ? work : null
}

export function parseVersion(input: unknown): Parsed<VersionRef> {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>
  const work = parseWork(v.work)
  if (!work) return { ok: false, error: "name the work item: a link to the issue or change, or owner/repo#12" }
  const link = text(v.link)
  if (!/^https?:\/\/\S+$/i.test(link) || link.length > LINK_MAX) return { ok: false, error: "name the version: link must be an http(s) link the owner can open" }
  const hash = text(v.hash).toLowerCase()
  if (!HASH.test(hash)) return { ok: false, error: "name the version: hash must be a full git commit (40 characters) or a full SHA-256 (64 characters)" }
  return { ok: true, value: { work, link, hash } }
}

/** What an agent passes, with `file` turned into its hash. Runs beside the
 *  agent, in its workspace, where the file is. */
export function withFileHash(input: Record<string, unknown>, cwd: string): Parsed<Record<string, unknown>> {
  const { file, ...rest } = input
  if (!text(file) || text(rest.hash)) return { ok: true, value: rest }
  try {
    const hash = createHash("sha256").update(readFileSync(resolve(cwd, text(file)))).digest("hex")
    return { ok: true, value: { ...rest, hash } }
  } catch (e: any) {
    return { ok: false, error: `couldn't read file "${text(file)}" (${e?.code ?? e?.message ?? e})` }
  }
}

export const shortHash = (hash: string) => hash.slice(0, 10)
