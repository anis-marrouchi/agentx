import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, type Stats } from "fs"
import { resolve, join, relative, dirname } from "path"
import { isWikiArticleType } from "./types"
import type { WikiArticle, WikiArticleMeta, WikiEntry, WikiIndex, WikiAccess } from "./types"
import { buildIndex, buildIndexCached, scoreAll } from "../memory/bm25"
import { askSeat } from "../decisions/seat"
import {
  DEFAULT_SHORTLIST,
  WIKI_RERANK_SEAT,
  rerankQuestions,
  rerankState,
  toRanking,
  type RerankCandidate,
} from "../decisions/seats/wiki-rerank"
import { ancestryScore as ancestryOf } from "@/graph"
import { LockBusyError, withLock } from "./facts/ledger-file"
import { IMPORTANCE_LEVELS, type Importance, type WikiStatement } from "./ontology/types"

/** The title as one frontmatter line. A quote, backslash or newline would
 *  break the plain `"..."` form, so such a title is written as a JSON string
 *  (valid YAML too) and read back by parseArticle (#2068). Other titles keep
 *  the plain form, so existing pages and their approval hashes don't move. */
export function frontmatterTitle(title: string | undefined): string {
  const t = title ?? ""
  return /["\\\r\n\u0000-\u001f]/.test(t) ? JSON.stringify(t) : `"${t}"`
}

/** What counting needs from a raw entry, without its text. */
export interface EntryHead {
  id: string
  agentId: string
}

function isImportance(s: string): s is Importance {
  return (IMPORTANCE_LEVELS as readonly string[]).includes(s)
}

/** Read the one-line JSON `statements:` value. A statement without a
 *  property or value is dropped; a line that is not JSON drops them all,
 *  since a half-read list would show wrong facts as complete. */
export function parseStatements(line: string): WikiStatement[] | undefined {
  if (!line) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return undefined // not JSON: treat the page as having no statements
  }
  if (!Array.isArray(parsed)) return undefined
  const out = parsed.filter((s): s is WikiStatement =>
    typeof s === "object" && s !== null
    && typeof (s as WikiStatement).property === "string" && (s as WikiStatement).property !== ""
    && typeof (s as WikiStatement).value === "string" && (s as WikiStatement).value !== "")
  return out.length ? out : undefined
}

// --- Wiki Store: filesystem-based knowledge base with permissions ---
//
// Structure:
//   .agentx/wiki/
//     _index.md          # Master index with aliases
//     _backlinks.json    # Reverse link index
//     raw/entries/        # One .md per ingested entry
//     {directories}/     # Articles organized by type
//
// Permission model:
//   - private: only owner agent reads/writes
//   - shared: owner writes, listed agents read
//   - public: owner writes, all agents read

/**
 * Order version file names oldest first: by timestamp, then by the counter
 * suffix that saveVersion adds when two writes share a millisecond
 * (`<ts>.md` < `<ts>-1.md` < `<ts>-2.md` < ... < `<ts>-10.md`).
 */
function compareVersionNames(a: string, b: string): number {
  const split = (f: string): [string, number] => {
    const m = /^(.*Z)(?:-(\d+))?\.md$/.exec(f)
    return m ? [m[1], m[2] ? Number(m[2]) : 0] : [f, 0]
  }
  const [ta, na] = split(a)
  const [tb, nb] = split(b)
  return ta < tb ? -1 : ta > tb ? 1 : na - nb
}

export class WikiStore {
  readonly baseDir: string
  private rawDir: string
  private log: (...args: unknown[]) => void
  /** How long a write waits for another process holding the page's lock. */
  lockWaitMs = 5000

  constructor(
    baseDir: string = resolve(process.cwd(), ".agentx/wiki"),
    log: (...args: unknown[]) => void = console.error.bind(console, "[wiki]"),
  ) {
    this.baseDir = baseDir
    this.rawDir = resolve(baseDir, "raw/entries")
    this.log = log

    mkdirSync(this.rawDir, { recursive: true })
    mkdirSync(resolve(baseDir, "raw"), { recursive: true })

    // Initialize schema if missing
    this.ensureSchema()
  }

  // --- Permission checks ---

  /**
   * Check if an agent can read an article.
   */
  canRead(article: WikiArticleMeta, agentId?: string): boolean {
    if (article.access === "public") return true
    if (!agentId) return false
    if (article.owner === agentId) return true
    if (article.access === "shared" && article.sharedWith?.includes(agentId)) return true
    return false
  }

  /**
   * Check if an agent can write an article.
   */
  canWrite(article: WikiArticleMeta, agentId: string): boolean {
    return article.owner === agentId
  }

  // --- Raw entries (ingestion) ---

  /**
   * Add a raw entry (from a conversation, cron result, etc.)
   */
  addEntry(entry: WikiEntry): string {
    const filename = `${entry.date}_${entry.id}.md`
    const filepath = resolve(this.rawDir, filename)

    const frontmatter = [
      "---",
      `id: ${entry.id}`,
      `date: ${entry.date}`,
      `agent: ${entry.agentId}`,
      `source: ${entry.source}`,
    ]
    if (entry.sourceContext) frontmatter.push(`context: ${entry.sourceContext}`)
    if (entry.meta) {
      for (const [k, v] of Object.entries(entry.meta)) {
        frontmatter.push(`${k}: ${JSON.stringify(v)}`)
      }
    }
    frontmatter.push("---", "", entry.content)

    writeFileSync(filepath, frontmatter.join("\n"))
    this.heads?.delete(filename)
    this.appendLog("ingest", `${entry.id} from ${entry.agentId} via ${entry.source}`)
    return filename
  }

  /** Read only the named entries. Files are `<date>_<id>.md`, so one
   *  directory listing finds them without parsing the rest. */
  readEntries(ids: string[]): WikiEntry[] {
    if (ids.length === 0 || !existsSync(this.rawDir)) return []
    const wanted = new Set(ids)
    const out: WikiEntry[] = []
    for (const file of readdirSync(this.rawDir)) {
      const id = file.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}_/, "")
      if (!wanted.has(id)) continue
      const entry = this.parseEntry(readFileSync(resolve(this.rawDir, file), "utf-8"), file)
      if (entry) out.push(entry)
    }
    return out
  }

  /**
   * List raw entries, optionally filtered by agent or date range.
   */
  listEntries(filter?: { agentId?: string; after?: string; before?: string }): WikiEntry[] {
    if (!existsSync(this.rawDir)) return []

    const files = readdirSync(this.rawDir).filter(f => f.endsWith(".md")).sort()
    const entries: WikiEntry[] = []

    for (const file of files) {
      const content = readFileSync(resolve(this.rawDir, file), "utf-8")
      const entry = this.parseEntry(content, file)
      if (!entry) continue

      if (filter?.agentId && entry.agentId !== filter.agentId) continue
      if (filter?.after && entry.date < filter.after) continue
      if (filter?.before && entry.date > filter.before) continue

      entries.push(entry)
    }

    return entries
  }

  /** id and agent per raw entry file; null for a file that does not parse. */
  private heads?: Map<string, EntryHead | null>

  /**
   * The id and agent of every raw entry, for counts (GET /wiki/agents).
   * Reading all 30k entry files took 12 s on the Mac's main thread, even
   * reading only their first KB (#2648). Raw entries are immutable, so
   * each file is read once and its head kept in raw/_heads.json; later
   * calls list the folder and read only files not seen before.
   */
  listEntryHeads(): EntryHead[] {
    if (!existsSync(this.rawDir)) return []
    const file = resolve(this.baseDir, "raw/_heads.json")
    if (!this.heads) {
      this.heads = new Map()
      if (existsSync(file)) {
        try {
          const saved = JSON.parse(readFileSync(file, "utf-8")) as Record<string, EntryHead | null>
          for (const [name, head] of Object.entries(saved)) this.heads.set(name, head)
        } catch (err) {
          this.log(`raw/_heads.json not read, rebuilding it: ${(err as Error).message}`)
        }
      }
    }
    const heads = this.heads
    const files = readdirSync(this.rawDir).filter(f => f.endsWith(".md")).sort()
    const present = new Set(files)
    let changed = false
    for (const name of [...heads.keys()]) {
      if (!present.has(name)) { heads.delete(name); changed = true }
    }
    const out: EntryHead[] = []
    for (const name of files) {
      let head = heads.get(name)
      if (head === undefined) {
        const entry = this.parseEntry(readFileSync(resolve(this.rawDir, name), "utf-8"), name)
        head = entry ? { id: entry.id, agentId: entry.agentId } : null
        heads.set(name, head)
        changed = true
      }
      if (head) out.push(head)
    }
    if (changed) {
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(heads)))
      renameSync(tmp, file)
    }
    return out
  }

  private parseEntry(content: string, filename: string): WikiEntry | null {
    const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!fmMatch) return null

    const fm = fmMatch[1]
    const body = fmMatch[2].trim()

    const get = (key: string): string => {
      const m = fm.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))
      return m?.[1]?.trim() || ""
    }

    // Everything addEntry wrote that is not one of the five named keys is
    // `meta`, JSON-encoded one key per line. Dropping it here is what made
    // graphPath 0%: the capture path stamps intentPath onto every entry,
    // `wiki absorb` reads entry.meta.intentPath to propagate it onto the
    // article, and this parser never returned a meta at all — so absorb
    // always fell through to a fingerprint lookup its own comment calls
    // unreliable, and the retrieval scorer multiplied the graph weight
    // (0.6 of the hybrid score) by zero for every article ever compiled.
    const KNOWN = new Set(["id", "date", "agent", "source", "context"])
    const meta: Record<string, unknown> = {}
    for (const line of fm.split("\n")) {
      const m = line.match(/^(\w+):\s*(.+)$/)
      if (!m || KNOWN.has(m[1])) continue
      try {
        meta[m[1]] = JSON.parse(m[2])
      } catch {
        meta[m[1]] = m[2].trim()
      }
    }

    return {
      id: get("id") || filename.replace(".md", ""),
      date: get("date"),
      agentId: get("agent"),
      source: get("source"),
      sourceContext: get("context") || undefined,
      content: body,
      meta: Object.keys(meta).length > 0 ? meta : undefined,
    }
  }

  // --- Articles (compiled knowledge) ---

  /**
   * Run `fn` holding the page's lock, so a read → change → write inside it
   * can't lose a write from another process. Every `writeArticle` takes
   * the same lock; re-entrant within one process. Locks live under
   * `_locks/`, which page listings skip. Throws LockBusyError when another
   * holder keeps it past the wait.
   */
  withArticleLock<T>(path: string, fn: () => T): T {
    const lock = `${resolve(this.baseDir, "_locks", path)}.lock`
    return withLock(resolve(this.baseDir, path), fn, { lock, what: `wiki page ${path}`, timeoutMs: this.lockWaitMs, staleMs: 10_000 })
  }

  /**
   * Write or update a wiki article.
   */
  writeArticle(
    path: string,
    meta: WikiArticleMeta,
    content: string,
    agentId: string,
  ): boolean {
    try {
      return this.withArticleLock(path, () => this.writeArticleLocked(path, meta, content, agentId))
    } catch (e) {
      if (!(e instanceof LockBusyError)) throw e
      this.log(e.message)
      return false
    }
  }

  private writeArticleLocked(path: string, meta: WikiArticleMeta, content: string, agentId: string): boolean {
    // LLM picks the path. We just write the file.
    const existing = this.readArticle(path)
    if (existing && !this.canWrite(existing.meta, agentId)) {
      this.log(`Permission denied: "${agentId}" cannot write "${path}" (owner: ${existing.meta.owner})`)
      return false
    }

    // Drop invalid `type` at write time. The parser already rejects invalid
    // values on read (returns type=undefined), so silently serialising a
    // stray value would cause the round-trip to look fine but the article
    // to render as "untyped" in the catalog. Log + drop beats surprise.
    if (meta.type && !isWikiArticleType(meta.type)) {
      this.log(`Dropping invalid article type "${meta.type}" for "${path}" — enum is [person, project, place, concept, event, decision, pattern]`)
      meta = { ...meta, type: undefined }
    }

    const fullPath = resolve(this.baseDir, path)

    // Version the previous content before overwriting (immutable history)
    if (existing) {
      this.saveVersion(path, fullPath)
    }

    mkdirSync(dirname(fullPath), { recursive: true })

    const frontmatter = [
      "---",
      `title: ${frontmatterTitle(meta.title)}`,
    ]
    if (meta.type) frontmatter.push(`type: ${meta.type}`)
    if (meta.related?.length) {
      frontmatter.push(`related: [${meta.related.map(t => `"${t}"`).join(", ")}]`)
    }
    frontmatter.push(
      `tags: [${(meta.tags || []).map(t => `"${t}"`).join(", ")}]`,
      `owner: ${meta.owner}`,
      `access: ${meta.access}`,
    )
    if (meta.sharedWith?.length) {
      frontmatter.push(`shared_with: [${meta.sharedWith.map(s => `"${s}"`).join(", ")}]`)
    }
    frontmatter.push(
      `created: ${meta.created}`,
      `last_updated: ${meta.lastUpdated}`,
      `sources: [${meta.sources.map(s => `"${s}"`).join(", ")}]`,
    )
    if (meta.graphPath?.length) {
      frontmatter.push(`graph_path: [${meta.graphPath.map(s => `"${s}"`).join(", ")}]`)
    }
    // Ontology fields (#811). Statements go on one line as JSON, which
    // is also valid YAML, so the line-based reader below stays simple.
    if (meta.class) frontmatter.push(`class: ${meta.class}`)
    if (meta.importance) frontmatter.push(`importance: ${meta.importance}`)
    if (meta.importanceProposed) frontmatter.push(`importance_proposed: ${meta.importanceProposed}`)
    if (meta.date) frontmatter.push(`date: ${meta.date}`)
    if (meta.rolledUpInto) frontmatter.push(`rolled_up_into: ${JSON.stringify(meta.rolledUpInto)}`)
    if (meta.aliases?.length) frontmatter.push(`aliases: ${JSON.stringify(meta.aliases)}`)
    if (meta.statements?.length) frontmatter.push(`statements: ${JSON.stringify(meta.statements)}`)
    frontmatter.push("---", "", content)

    writeFileSync(fullPath, frontmatter.join("\n"))
    const action = existing ? "update" : "create"
    this.appendLog(action, `${meta.title} [${(meta.tags || []).slice(0, 5).join(", ")}] by ${agentId} at ${path}`)
    return true
  }

  // --- Article Versioning ---

  /**
   * Save current article content as an immutable version before overwriting.
   * Versions stored in _versions/{article-path}/{timestamp}.md
   */
  private saveVersion(articlePath: string, fullPath: string): void {
    try {
      if (!existsSync(fullPath)) return
      const content = readFileSync(fullPath, "utf-8")
      const ts = new Date().toISOString().replace(/[:.]/g, "-")
      const versionDir = resolve(this.baseDir, "_versions", articlePath.replace(/\.md$/, ""))
      mkdirSync(versionDir, { recursive: true })
      // Two writes inside one millisecond share a timestamp: the later one
      // gets a counter suffix (`<ts>-1.md`, ...) instead of overwriting.
      for (let n = 0; ; n++) {
        try {
          writeFileSync(resolve(versionDir, `${n ? `${ts}-${n}` : ts}.md`), content, { flag: "wx" })
          return
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
        }
      }
    } catch {
      // Version save is best-effort
    }
  }

  /**
   * List all versions of an article (newest first).
   */
  getVersions(articlePath: string): Array<{ timestamp: string; path: string }> {
    const versionDir = resolve(this.baseDir, "_versions", articlePath.replace(/\.md$/, ""))
    if (!existsSync(versionDir)) return []

    try {
      return readdirSync(versionDir)
        .filter(f => f.endsWith(".md"))
        .sort(compareVersionNames)
        .reverse()
        .map(f => ({
          timestamp: f.replace(/\.md$/, "").replace(/-/g, (m, i) => i < 19 ? (i === 10 ? "T" : i === 13 || i === 16 ? ":" : "-") : m),
          path: resolve(versionDir, f),
        }))
    } catch {
      return []
    }
  }

  /**
   * Restore a specific version of an article, holding the page's lock.
   * Throws LockBusyError when another process holds the page.
   */
  restoreVersion(articlePath: string, versionTimestamp: string): boolean {
    const versions = this.getVersions(articlePath)
    const version = versions.find(v => v.timestamp === versionTimestamp)
      ?? versions.find(v => v.timestamp.startsWith(versionTimestamp))
    if (!version) return false
    return this.withArticleLock(articlePath, () => this.restoreLocked(articlePath, version.path, versionTimestamp))
  }

  private restoreLocked(articlePath: string, versionPath: string, versionTimestamp: string): boolean {
    try {
      const content = readFileSync(versionPath, "utf-8")
      const fullPath = resolve(this.baseDir, articlePath)
      // Save current as a version too before restoring
      this.saveVersion(articlePath, fullPath)
      writeFileSync(fullPath, content)
      this.appendLog("restore", `${articlePath} restored to ${versionTimestamp}`)
      return true
    } catch {
      return false
    }
  }

  /**
   * Read an article. Returns null if not found.
   */
  readArticle(path: string): WikiArticle | null {
    const fullPath = resolve(this.baseDir, path)
    if (!existsSync(fullPath)) return null

    const raw = readFileSync(fullPath, "utf-8")
    return this.parseArticle(raw, path)
  }

  /**
   * Read an article with permission check.
   */
  readArticleAs(path: string, agentId: string): WikiArticle | null {
    const article = this.readArticle(path)
    if (!article) return null
    if (!this.canRead(article.meta, agentId)) return null
    return article
  }

  private parseArticle(raw: string, path: string): WikiArticle | null {
    const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!fmMatch) return null

    const fm = fmMatch[1]
    const content = fmMatch[2].trim()

    const get = (key: string): string => {
      const m = fm.match(new RegExp(`^${key}:\\s*(.+)$`, "m"))
      return m?.[1]?.trim().replace(/^"(.*)"$/, "$1") || ""
    }
    // The title alone is JSON-escaped when it holds a quote, backslash or
    // newline (frontmatterTitle). Older pages keep the plain quoted form.
    const getTitle = (): string => {
      const raw = fm.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? ""
      if (raw.startsWith('"') && raw.endsWith('"') && raw.includes("\\")) {
        try {
          const parsed: unknown = JSON.parse(raw)
          if (typeof parsed === "string") return parsed
        } catch {
          // not JSON (an older title with a stray backslash): plain form below
        }
      }
      return get("title")
    }

    const getArray = (key: string): string[] => {
      const m = fm.match(new RegExp(`^${key}:\\s*\\[(.*)\\]$`, "m"))
      if (!m) return []
      // Quoted items may hold commas — related titles often do, e.g.
      // "Reviewed: NOT READY, Then READY". Unquoted legacy items may not.
      // Items are written unescaped, so a quoted item may also hold quotes
      // ("Carbon "12 M" Fix"): it ends only at a quote before a comma or the end.
      return [...m[1].matchAll(/\s*(?:"(.*?)"(?=\s*(?:,|$))|([^,]+))/g)]
        .map(x => (x[1] ?? x[2]).trim())
        .filter(Boolean)
    }

    // `type` and `kind` are the new structural spine; no longer stuffed into tags.
    // Legacy articles may have a `kind:` field; we promote it to `type` on read so
    // the migration (Phase 2) can patch it in place.
    const rawType = get("type") || get("kind")
    const validTypes = new Set([
      "person", "project", "place", "concept", "event", "decision", "pattern",
    ])
    const type = validTypes.has(rawType) ? (rawType as WikiArticleMeta["type"]) : undefined

    const tags = getArray("tags").filter((v, i, a) => v && a.indexOf(v) === i)
    const related = getArray("related")
    const graphPath = getArray("graph_path")
    const aliases = getArray("aliases")
    const importance = get("importance")
    const importanceProposed = get("importance_proposed")
    const date = get("date")
    return {
      meta: {
        title: getTitle(),
        type,
        related: related.length ? related : undefined,
        tags,
        owner: get("owner"),
        access: (get("access") as WikiAccess) || "public",
        sharedWith: getArray("shared_with"),
        created: get("created"),
        lastUpdated: get("last_updated"),
        sources: getArray("sources"),
        graphPath: graphPath.length ? graphPath : undefined,
        class: /^[a-z][a-z0-9_]*$/.test(get("class")) ? get("class") : undefined,
        importance: isImportance(importance) ? importance : undefined,
        importanceProposed: isImportance(importanceProposed) ? importanceProposed : undefined,
        date: /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : undefined,
        rolledUpInto: get("rolled_up_into") || undefined,
        aliases: aliases.length ? aliases : undefined,
        statements: parseStatements(get("statements")),
      },
      content,
      path,
    }
  }

  // --- Index and discovery ---

  /**
   * List all articles accessible to an agent.
   */
  /** Catalog per agent, valid while no article file changed. The walk is
   *  repeated (names, mtimes, sizes) but the frontmatter parse of every
   *  article is not; on a wiki of ten thousand files that parse was the
   *  cost of every fresh session. */
  private listCache = new Map<string, { signature: string; articles: WikiArticle[] }>()

  listArticles(agentId: string): WikiArticle[] {
    return this.listCached(agentId)
  }

  /** Every article whatever its access, for the owner's own views. */
  listAllArticles(): WikiArticle[] {
    return this.listCached(null)
  }

  private listCached(agentId: string | null): WikiArticle[] {
    const relPaths: string[] = []
    const sig: string[] = []
    this.walkDir(this.baseDir, (filePath, stat) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return
      relPaths.push(relPath)
      sig.push(`${relPath}:${stat?.mtimeMs ?? "?"}:${stat?.size ?? "?"}`)
    })
    const signature = sig.join("|")
    const key = agentId ?? "\u0000all"
    const hit = this.listCache.get(key)
    if (hit && hit.signature === signature) return hit.articles.slice()

    const articles: WikiArticle[] = []
    for (const relPath of relPaths) {
      const article = this.readArticle(relPath)
      if (article && (agentId === null || this.canRead(article.meta, agentId))) {
        articles.push(article)
      }
    }
    this.listCache.set(key, { signature, articles })
    return articles.slice()
  }

  /**
   * Search articles by keyword. Returns articles the agent can read.
   */
  search(query: string, agentId: string, maxResults: number = 10): WikiArticle[] {
    const queryLower = query.toLowerCase()
    const articles: WikiArticle[] = []

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return

      const article = this.readArticle(relPath)
      if (!article || !this.canRead(article.meta, agentId)) return
      articles.push(article)
    })

    if (articles.length === 0) return []

    // BM25 over article content (cached to disk)
    const docs = articles.map((a) => a.content)
    const cachePath = resolve(this.baseDir, "_bm25_cache.json")
    const index = buildIndexCached(docs, cachePath)
    const bm25Scores = scoreAll(query, index)
    const scoreMap = new Map(bm25Scores.map((r) => [r.docIndex, r.score]))

    const results = articles.map((article, i) => {
      let score = scoreMap.get(i) ?? 0
      // Additive bonuses for title and tag matches
      if (article.meta.title.toLowerCase().includes(queryLower)) score += 10
      if (article.meta.tags?.some(t => t.toLowerCase().includes(queryLower))) score += 5
      return { article, score }
    })

    return results
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults)
      .map((r) => r.article)
  }

  /**
   * findRelevant, then re-ranked by the wiki-rerank seat.
   *
   * Recall comes from findRelevant rather than search() because
   * findRelevant is the function everything actually calls — search()
   * turned out to have no callers at all. Additive on purpose: the
   * synchronous findRelevant is untouched and its existing callers stay
   * as they are. Measured on the 12-query eval against this
   * wiki, re-ranking moves R@1 from 33.3% to 50.0% and R@3 from 41.7% to
   * 66.7%, for about $0.0005 and 550ms a query.
   *
   * Fail-open in every direction. Seat off, backend down, no key, fewer
   * than two candidates — all return BM25's own order, which is what the
   * caller would have got anyway.
   *
   * Note what this cannot do: it only reorders what BM25 shortlisted. In
   * the eval R@3 sat exactly on that ceiling, so every remaining miss was
   * an article BM25 never returned. Widening the shortlist does not fix
   * that — past 30 the extra candidates measurably diluted the ranking.
   */
  async findRelevantReranked(
    query: string,
    agentId?: string,
    maxResults = 10,
    opts: { shortlist?: number; excerptChars?: number } = {},
  ): Promise<WikiArticle[]> {
    const shortlist = Math.max(maxResults, opts.shortlist ?? DEFAULT_SHORTLIST)
    const pool = this.findRelevant(query, agentId, shortlist)
    if (pool.length < 2) return pool.slice(0, maxResults)

    const candidates: RerankCandidate[] = pool.map((article, i) => ({
      // Index, not title: titles are not unique across a wiki and a
      // Choice needs distinct keys.
      id: `c${i}`,
      title: article.meta.title || `(untitled ${i})`,
      tags: article.meta.tags,
      excerpt: article.content,
    }))

    const result = await askSeat(
      WIKI_RERANK_SEAT,
      rerankState({ query, candidates, excerptChars: opts.excerptChars }),
      rerankQuestions(candidates),
      { incumbent: { best: candidates[0].id }, features: { agent: agentId ?? "unknown" } },
    )
    if (!result || result.mode !== "active") return pool.slice(0, maxResults)

    const ranking = toRanking(result.answers as never, candidates)
    return ranking.ranked
      .map((id) => pool[Number(id.slice(1))])
      .filter((a): a is WikiArticle => Boolean(a))
      .slice(0, maxResults)
  }

  /**
   * Find articles relevant to a message (for context injection).
   *
   * Scoring:
   *   - BM25 over title+tags+content (always)
   *   - + ancestry bonus if the caller classified the message through the
   *     intent graph and articles carry `graphPath` from a previous classification
   *
   * `weights.graph` is scaled against `weights.bm25`. When the caller omits
   * `messagePath`, retrieval collapses to pure BM25 and matches legacy behavior.
   */
  findRelevant(
    message: string,
    agentId?: string,
    maxArticles: number = 3,
    messagePath?: string[],
    weights: { graph: number; bm25: number } = { graph: 0.6, bm25: 0.4 },
  ): WikiArticle[] {
    const articles: WikiArticle[] = []

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return

      const article = this.readArticle(relPath)
      if (!article || !this.canRead(article.meta, agentId)) return
      articles.push(article)
    })

    if (articles.length === 0) return []

    const docs = articles.map(
      (a) => `${a.meta.title} ${(a.meta.tags || []).join(" ")} ${a.content}`,
    )
    const cachePath = resolve(this.baseDir, "_bm25_relevance_cache.json")
    const index = buildIndexCached(docs, cachePath)
    const bm25Scores = scoreAll(message, index)

    // Normalize BM25 so the two signals live on [0,1] before the weighted sum.
    const maxBm25 = bm25Scores.reduce((m, s) => Math.max(m, s.score), 0) || 1
    const bm25Map = new Map(bm25Scores.map((s) => [s.docIndex, s.score / maxBm25]))

    const hasGraph = !!(messagePath && messagePath.length > 0)
    const scored = articles.map((article, i) => {
      const bm25 = bm25Map.get(i) ?? 0
      let ancestry = 0
      if (hasGraph && article.meta.graphPath?.length) {
        ancestry = ancestryOf(messagePath!, article.meta.graphPath)
      }
      // When the caller passed no path, BM25 gets the full weight.
      const combined = hasGraph
        ? weights.graph * ancestry + weights.bm25 * bm25
        : bm25
      return { article, score: combined }
    })

    return scored
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxArticles)
      .map((r) => r.article)
  }

  /**
   * Build context string from relevant wiki articles for prompt injection.
   * Token-efficient: includes title + first ~500 chars of each article.
   */
  buildContext(articles: WikiArticle[], maxChars: number = 4000): string {
    if (articles.length === 0) return ""

    const lines: string[] = ["[Wiki Knowledge]"]

    let totalChars = 0
    for (const article of articles) {
      const header = `\n## ${article.meta.title} [${(article.meta.tags || []).slice(0, 3).join(", ")}]`
      const body = article.content.length > 600
        ? article.content.slice(0, 600) + "..."
        : article.content

      const chunk = header + "\n" + body
      if (totalChars + chunk.length > maxChars) break

      lines.push(chunk)
      totalChars += chunk.length
    }

    lines.push("\n[End Wiki Knowledge]")
    return lines.join("\n")
  }

  /**
   * Rebuild the master index.
   */
  rebuildIndex(): WikiIndex {
    const articles: WikiIndex["articles"] = []
    const backlinks = new Map<string, number>()

    // The pages' paths, times and sizes. When none changed since the last
    // rebuild, that index is still right: a burst of callers (GET
    // /wiki/agents rebuilds every agent's index) gets one rebuild, not one
    // parse and three file writes each (#2648). WIKI.md and log.md are
    // written by the rebuild itself, so they are left out.
    const relPaths: string[] = []
    const sig: string[] = []
    this.walkDir(this.baseDir, (filePath, stat) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return
      if (relPath === "WIKI.md" || relPath === "log.md") return
      relPaths.push(relPath)
      sig.push(`${relPath}:${stat?.mtimeMs ?? "?"}:${stat?.size ?? "?"}`)
    })
    const signature = sig.join("|")
    if (this.lastIndex?.signature === signature && existsSync(resolve(this.baseDir, "_index.json"))) {
      return { ...this.lastIndex.index, articles: this.lastIndex.index.articles.slice() }
    }

    for (const relPath of relPaths) {
      const article = this.readArticle(relPath)
      if (!article) continue

      // Count wikilinks for backlinks
      const links = article.content.match(/\[\[([^\]]+)\]\]/g) || []
      for (const link of links) {
        const target = link.replace(/\[\[|\]\]/g, "")
        backlinks.set(target, (backlinks.get(target) || 0) + 1)
      }

      // Extract aliases from title and tags
      const aliases = [article.meta.title.toLowerCase()]
      if (article.meta.tags) {
        aliases.push(...article.meta.tags.map(t => t.toLowerCase()))
      }

      articles.push({
        path: relPath,
        title: article.meta.title,
        type: article.meta.type,
        related: article.meta.related,
        tags: article.meta.tags || [],
        owner: article.meta.owner,
        access: article.meta.access,
        sharedWith: article.meta.sharedWith,
        aliases,
        backlinks: backlinks.get(article.meta.title) || 0,
        sources: article.meta.sources,
        lastUpdated: article.meta.lastUpdated,
        graphPath: article.meta.graphPath,
      })
    }

    const index: WikiIndex = {
      articles,
      lastRebuilt: new Date().toISOString(),
    }

    // Machine-readable index
    writeFileSync(
      resolve(this.baseDir, "_index.json"),
      JSON.stringify(index, null, 2),
    )

    // Farzapedia-style content catalog at _index.md — the one file the
    // agentic query reads to pick candidate articles by `type` + title.
    // Load-bearing in Phase 3; grouped by type, alphabetical within group.
    this.writeCatalog(articles, index.lastRebuilt)

    // Human-readable WIKI.md — legacy view, grouped by access level.
    const md = ["# Wiki Index", "", `Last rebuilt: ${index.lastRebuilt}`, ""]
    const byAccess = new Map<string, typeof articles>()
    for (const a of articles) {
      const bucket = a.access || "public"
      const list = byAccess.get(bucket) || []
      list.push(a)
      byAccess.set(bucket, list)
    }
    for (const [bucket, list] of Array.from(byAccess.entries()).sort()) {
      md.push(`## ${bucket}`, "")
      for (const a of list.sort((x, y) => x.title.localeCompare(y.title))) {
        const t = a.type ? ` [${a.type}]` : ""
        md.push(`- [${a.title}](${a.path})${t} — owner: ${a.owner}`)
      }
      md.push("")
    }
    writeFileSync(resolve(this.baseDir, "WIKI.md"), md.join("\n"))

    this.log(`Index rebuilt: ${articles.length} articles`)
    this.appendLog("rebuild-index", `${articles.length} articles indexed`)
    this.lastIndex = { signature, index }
    return { ...index, articles: articles.slice() }
  }

  /** The last index this store built and the page signature it was built from. */
  private lastIndex?: { signature: string; index: WikiIndex }

  /**
   * Write `_index.md` — the Farzapedia-style content catalog grouped by
   * article `type`. This is the one file the agentic query (Phase 3) reads
   * to pick candidate articles before walking the wikilink subgraph.
   *
   * Articles without a `type` land in "Untyped" at the bottom; the Phase 2
   * migration backfills those.
   */
  private writeCatalog(
    articles: WikiIndex["articles"],
    lastRebuilt: string,
  ): void {
    const typeOrder: Array<NonNullable<WikiArticleMeta["type"]> | "untyped"> = [
      "person", "project", "place", "concept", "event", "decision", "pattern", "untyped",
    ]
    const typeHeaders: Record<string, string> = {
      person: "## People",
      project: "## Projects",
      place: "## Places",
      concept: "## Concepts",
      event: "## Events",
      decision: "## Decisions",
      pattern: "## Patterns",
      untyped: "## Untyped (needs migration)",
    }

    const byType = new Map<string, typeof articles>()
    for (const a of articles) {
      const bucket = a.type || "untyped"
      const list = byType.get(bucket) || []
      list.push(a)
      byType.set(bucket, list)
    }

    const lines: string[] = [
      "# Wiki Content Catalog",
      "",
      `_Last rebuilt: ${lastRebuilt}_`,
      "",
      "Articles grouped by type. Agentic query walks this file first to pick candidates.",
      "",
    ]

    for (const type of typeOrder) {
      const list = byType.get(type)
      if (!list || list.length === 0) continue
      lines.push(typeHeaders[type] || `## ${type}`, "")
      for (const a of list.sort((x, y) => x.title.localeCompare(y.title))) {
        const access = a.access === "private" ? " (private)" : a.access === "shared" ? " (shared)" : ""
        const related = a.related?.length ? ` → [[${a.related.slice(0, 3).join("]], [[")}]]${a.related.length > 3 ? ", …" : ""}` : ""
        lines.push(`- [${a.title}](${a.path})${access}${related}`)
      }
      lines.push("")
    }

    writeFileSync(resolve(this.baseDir, "_index.md"), lines.join("\n"))
  }

  /**
   * Get wiki stats.
   */
  stats(): {
    totalArticles: number
    totalEntries: number
    articlesByType: Record<string, number>
    articlesByAccess: Record<string, number>
    articlesByOwner: Record<string, number>
  } {
    let totalArticles = 0
    const byType: Record<string, number> = {}
    const byAccess: Record<string, number> = {}
    const byOwner: Record<string, number> = {}

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_") || relPath === "WIKI.md") return

      const article = this.readArticle(relPath)
      if (!article) return

      totalArticles++
      for (const tag of (article.meta.tags || [])) {
        byType[tag] = (byType[tag] || 0) + 1
      }
      byAccess[article.meta.access] = (byAccess[article.meta.access] || 0) + 1
      byOwner[article.meta.owner] = (byOwner[article.meta.owner] || 0) + 1
    })

    const entryFiles = existsSync(this.rawDir)
      ? readdirSync(this.rawDir).filter(f => f.endsWith(".md")).length
      : 0

    return {
      totalArticles,
      totalEntries: entryFiles,
      articlesByType: byType,
      articlesByAccess: byAccess,
      articlesByOwner: byOwner,
    }
  }

  // --- Helpers ---

  // --- Log (chronological, append-only) ---

  /**
   * Append an entry to log.md.
   * Format: ## [YYYY-MM-DD HH:MM] action | details
   */
  appendLog(action: string, details: string): void {
    const logPath = resolve(this.baseDir, "log.md")
    const timestamp = new Date().toISOString().replace("T", " ").slice(0, 16)
    const entry = `## [${timestamp}] ${action} | ${details}\n\n`

    if (!existsSync(logPath)) {
      writeFileSync(logPath, "# Wiki Log\n\nChronological record of all wiki operations.\n\n")
    }

    appendFileSync(logPath, entry)
  }

  /**
   * Get recent log entries.
   */
  getLog(limit: number = 20): string[] {
    const logPath = resolve(this.baseDir, "log.md")
    if (!existsSync(logPath)) return []

    const content = readFileSync(logPath, "utf-8")
    const entries = content.split(/^## /m).filter(e => e.startsWith("[")).slice(-limit)
    return entries.map(e => e.trim())
  }

  // --- Schema ---

  /**
   * Create _schema.md if it doesn't exist.
   * This tells the LLM how to operate on the wiki.
   */
  private ensureSchema(): void {
    const schemaPath = resolve(this.baseDir, "_schema.md")
    if (existsSync(schemaPath)) return

    const schema = `# Wiki Schema

A personal wiki maintained by LLMs. Karpathy pattern: plain files, aggressive tagging,
structure emerges from data. The wiki is a compounding artifact.

## Structure

\`\`\`
wiki/
  _schema.md         # This file
  worldview.md       # YOUR mental model — the LLM reads this during absorb
  raw/entries/       # Immutable raw sources (conversations, imports, anything)
  [LLM-chosen dirs]  # Structure emerges from data — the LLM picks paths
\`\`\`

The LLM decides how to organize articles. You describe YOUR world in worldview.md.

## Article Format

\`\`\`yaml
---
title: "Staging Deployment Process"
tags: ["deploy", "staging", "devops", "process", "2026-04-06"]
owner: devops-agent
access: public
created: 2026-04-06
last_updated: 2026-04-06
sources: ["entry-id-1", "entry-id-2"]
---

Article content with [[wikilinks]] and section tags.

## Deploy Steps
<!-- tags: process, runbook, staging -->
Content specific to this section...
\`\`\`

## Tags

Tags are the primary context-narrowing mechanism. The more tags, the better.

Tag aggressively:
- **Who**: people, agents, teams involved
- **What**: project, client, topic, technology
- **When**: dates, periods, milestones
- **Where**: server, environment, channel
- **How**: process, decision, pattern
- **Your terms**: whatever vocabulary makes sense in YOUR world

Section tags (\`<!-- tags: ... -->\`) let different parts of an article
match different queries. A deploy article might have sections tagged
"runbook" and "incident" separately.

## Operations

### Absorb
Read raw entries → read worldview.md → tag aggressively → create/update articles.
Also identify GAPS: "We mention X but have no article for it."

### Query
Match by tags first → then keyword within matched articles → synthesize.
If agent is working on a specific project, only send content tagged for that project.

### Lint
Check for: orphan articles, broken [[wikilinks]], untagged articles,
articles over 100 lines that should split, mentioned-but-missing topics.

## Worldview

Edit \`worldview.md\` to describe YOUR world. This is not a schema — it's your
mental model. The LLM reads it during absorb to understand where things go.

Example worldview.md:
\`\`\`
I'm the founder of Acme Corp.
We build software products.
Our agents: Marketing Bot, DevOps Bot, Coordinator.
Clients: ClientA (enterprise), ClientB (startup).
Infrastructure: local dev machine, cloud server.
We use GitLab for version control.
\`\`\`
`

    writeFileSync(schemaPath, schema)
    this.log("Created _schema.md")
  }

  // --- Wikilinks and Backlinks ---

  /**
   * Extract all [[wikilinks]] from article content.
   */
  extractWikilinks(content: string): string[] {
    const matches = content.match(/\[\[([^\]]+)\]\]/g) || []
    return matches.map(m => m.replace(/\[\[|\]\]/g, ""))
  }

  /**
   * Build backlinks index: for each article, which other articles link to it.
   */
  buildBacklinks(): Record<string, string[]> {
    const backlinks: Record<string, string[]> = {}

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_") || relPath === "WIKI.md" || relPath === "log.md") return

      const content = readFileSync(filePath, "utf-8")
      const links = this.extractWikilinks(content)

      for (const link of links) {
        if (!backlinks[link]) backlinks[link] = []
        backlinks[link].push(relPath)
      }
    })

    // Save
    writeFileSync(
      resolve(this.baseDir, "_backlinks.json"),
      JSON.stringify(backlinks, null, 2),
    )

    return backlinks
  }

  /**
   * Get backlinks for a specific article title.
   */
  getBacklinks(title: string): string[] {
    const path = resolve(this.baseDir, "_backlinks.json")
    if (!existsSync(path)) return []
    try {
      const data = JSON.parse(readFileSync(path, "utf-8"))
      return data[title] || []
    } catch {
      return []
    }
  }

  // --- Tag-based filtering (Karpathy: tags are the context narrowing mechanism) ---

  /**
   * Find articles matching ANY of the given tags.
   * This is how agents get relevant context — only articles tagged with
   * the client/project/topic they're working on.
   */
  findByTags(tags: string[], agentId?: string, limit: number = 10): WikiArticle[] {
    const lowerTags = tags.map(t => t.toLowerCase())
    const results: Array<{ article: WikiArticle; score: number }> = []

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return

      const article = this.readArticle(relPath)
      if (!article) return
      if (agentId && !this.canRead(article.meta, agentId)) return

      // Score: how many of the requested tags match?
      const articleTags = (article.meta.tags || []).map(t => t.toLowerCase())
      // Also check section tags: <!-- tags: foo, bar -->
      const sectionTags = (article.content.match(/<!--\s*tags?:\s*([^>]+)\s*-->/gi) || [])
        .flatMap(m => m.replace(/<!--\s*tags?:\s*|\s*-->/gi, "").split(",").map(t => t.trim().toLowerCase()))

      const allTags = [...articleTags, ...sectionTags]
      const score = lowerTags.filter(t => allTags.includes(t)).length

      if (score > 0) {
        results.push({ article, score })
      }
    })

    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(r => r.article)
  }

  /**
   * Get all unique tags across all articles.
   */
  getAllTags(): Map<string, number> {
    const tagCounts = new Map<string, number>()

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return

      const article = this.readArticle(relPath)
      if (!article?.meta.tags) return

      for (const tag of article.meta.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1)
      }
    })

    return tagCounts
  }

  // --- Worldview (user's mental model — input to absorb) ---

  /**
   * Get the worldview file. This is the user's description of their world —
   * the LLM uses it during absorb to know where things go.
   * Returns null if not set.
   */
  getWorldview(): string | null {
    const path = resolve(this.baseDir, "worldview.md")
    if (!existsSync(path)) return null
    return readFileSync(path, "utf-8")
  }

  /**
   * Set the worldview. The user describes their world: companies, clients,
   * projects, team, processes. The LLM uses this as context during absorb.
   */
  setWorldview(content: string): void {
    writeFileSync(resolve(this.baseDir, "worldview.md"), content)
    this.appendLog("worldview", "Updated worldview")
  }

  // --- Lint ---

  /**
   * Run a lint pass on the wiki. Returns issues found.
   */
  lint(): Array<{ type: string; article: string; message: string }> {
    const issues: Array<{ type: string; article: string; message: string }> = []
    const allTitles = new Set<string>()
    const allLinks = new Map<string, string[]>() // article -> outbound links
    const articlePaths = new Map<string, string>() // title -> path

    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_") || relPath === "WIKI.md" || relPath === "log.md") return

      const article = this.readArticle(relPath)
      if (!article) return

      allTitles.add(article.meta.title)
      articlePaths.set(article.meta.title, relPath)

      const links = this.extractWikilinks(article.content)
      allLinks.set(relPath, links)

      // Check: article too long
      const lines = article.content.split("\n").length
      if (lines > 100) {
        issues.push({
          type: "bloated",
          article: relPath,
          message: `${lines} lines — consider splitting`,
        })
      }

      // Check: no sources
      if (!article.meta.sources?.length) {
        issues.push({
          type: "unsourced",
          article: relPath,
          message: "No sources listed in frontmatter",
        })
      }

      // Check: stub (too short)
      if (lines < 10 && article.content.trim().length < 100) {
        issues.push({
          type: "stub",
          article: relPath,
          message: "Very short article — needs enrichment",
        })
      }
    })

    // Check: broken wikilinks
    for (const [articlePath, links] of allLinks) {
      for (const link of links) {
        if (!allTitles.has(link)) {
          issues.push({
            type: "broken-link",
            article: articlePath,
            message: `[[${link}]] — target article not found`,
          })
        }
      }
    }

    // Check: orphan articles (no inbound links)
    const backlinks = this.buildBacklinks()
    for (const [title, path] of articlePaths) {
      if (!backlinks[title] || backlinks[title].length === 0) {
        issues.push({
          type: "orphan",
          article: path,
          message: `No other articles link to "${title}"`,
        })
      }
    }

    this.appendLog("lint", `Found ${issues.length} issues`)
    return issues
  }

  // --- Absorb summary (for automated cron) ---

  /**
   * Get unabsorbed entries (entries not referenced by any article's sources field).
   */
  getUnabsorbedEntries(): WikiEntry[] {
    const allSources = new Set<string>()

    // Collect all source IDs referenced by articles
    this.walkDir(this.baseDir, (filePath) => {
      if (!filePath.endsWith(".md")) return
      const relPath = relative(this.baseDir, filePath)
      if (relPath.startsWith("raw/") || relPath.startsWith("_")) return

      const article = this.readArticle(relPath)
      if (article?.meta.sources) {
        for (const s of article.meta.sources) allSources.add(s)
      }
    })

    // Find entries not in any article's sources
    const entries = this.listEntries()
    return entries.filter(e => !allSources.has(e.id))
  }

  /**
   * Build an absorb prompt for unprocessed entries.
   * Returns a prompt string an agent can execute to compile entries into articles.
   */
  buildAbsorbPrompt(maxEntries: number = 20): string | null {
    const unabsorbed = this.getUnabsorbedEntries().slice(0, maxEntries)
    if (unabsorbed.length === 0) return null

    const entrySummaries = unabsorbed.map(e =>
      `[${e.date} ${e.agentId} via ${e.source}] ${e.content.slice(0, 200)}`
    ).join("\n\n")

    return `/wiki absorb\n\nThere are ${unabsorbed.length} unprocessed entries. Read each, understand what it means, and create or update wiki articles.\n\n${entrySummaries}`
  }

  private walkDir(dir: string, callback: (filePath: string, stat?: Stats) => void): void {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir)) {
      // Every caller drops raw/ and _ paths; not walking them saves a stat
      // per raw entry (30k on the Mac, #2648).
      if (dir === this.baseDir && (entry === "raw" || entry.startsWith("_"))) continue
      const full = join(dir, entry)
      const stat = statSync(full)
      if (stat.isDirectory()) {
        this.walkDir(full, callback)
      } else {
        callback(full, stat)
      }
    }
  }
}
