import { readFileSync, readdirSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync } from "fs"
import { resolve } from "path"
import { buildIndex, buildIndexCached, scoreAll } from "../memory/bm25"
import { FactLedger } from "@/wiki/facts/ledger"
import type { Provenance } from "./fact-freshness"
import { memoryContextLines, renderMemoryBlock, type ContextLine } from "./memory-context"
import { isMajor, levelByRule, levelOf, levelRank, type FactLevel, type Importance, isTaskNote } from "./memory-level"
import { projectForFact, sameProject, sharedWithProject, type RecallCue } from "./memory-project"
import { containsSecret, factTrust, initialReview, isInjectable, trustForChannel, type FactReview, type SourceTrust } from "./memory-trust"
import { isNodeFact } from "./node-facts"
import { backupFacts, MAX_BACKUPS, recordRun, type TidyRun } from "@/improve/tidy"
import { LockBusyError, withLock } from "@/wiki/facts/ledger-file"

// --- Persistent agent memory store ---
// JSONL-based. One file per agent: .agentx/memory/{agentId}.jsonl
// Extracted by Haiku post-conversation, injected pre-conversation.
// What may be stored and injected: memory-trust.ts.

export interface MemoryFact {
  id: string
  agentId: string
  /** "secret" is legacy: no longer extracted, never injected. */
  category: "fact" | "secret" | "preference" | "commitment" | "task-state"
  content: string
  keywords: string[]
  source: { channel: string; chatId: string; sender: string; date: string; trust?: SourceTrust }
  /** "held" facts wait for an operator before they are injected. */
  review?: FactReview
  reviewedBy?: string
  reviewedAt?: string
  createdAt: string
  expiresAt?: string
  /** Where the fact was checked (#273). Absent on facts nobody checked. */
  provenance?: Partial<Provenance>
  /** Flagged by `agentx memory facts flag-unsourced`: volatile, no source. */
  unverified?: { since: string; reason: string }
  /** How much it matters, why, and who said so (#3728, memory-level.ts). */
  level?: FactLevel
  /** The project it is about; null when it names none, or several. Absent
   *  on facts stored before #3728, which are read by the same rule. */
  project?: string | null
  /** A task note the nightly tidy has already turned into lasting facts. */
  distilledAt?: string
  // Spaced repetition fields
  accessCount?: number
  lastAccessed?: string
  nextReview?: string
  /** Review interval in days — doubles on each successful recall */
  intervalDays?: number
}

import { MAX_MEMORIES } from "./memory-limits"
export { MAX_MEMORIES }
const TASK_STATE_TTL_DAYS = 7
/** The project's major facts go first, up to this much of the 2,400
 *  characters; the rest of them fill what the agent's own facts leave. */
const SHARED_CHARS = 600
/** Cue matches this close to each other, as a share of the best one, count
 *  as the same match: then the level decides, then the date. */
const MATCH_BAND = 0.25

export type NewFact = Omit<MemoryFact, "id" | "createdAt">

const docOf = (m: MemoryFact): string => `${m.keywords.join(" ")} ${m.content}`

/** Best first: match to the cue (words, then the project in hand), then
 *  level, then the newer one. */
function rankByCue(facts: Array<{ memory: MemoryFact; score: number; here: boolean }>): MemoryFact[] {
  const top = Math.max(0, ...facts.map((f) => f.score))
  return facts
    .map((f) => ({
      m: f.memory,
      match: (top > 0 ? Math.ceil(f.score / top / MATCH_BAND) : 0) + (f.here ? 1 : 0),
      level: levelRank(levelOf(f.memory).value),
      at: Date.parse(f.memory.createdAt) || 0,
    }))
    .sort((a, b) => b.match - a.match || b.level - a.level || b.at - a.at)
    .map((x) => x.m)
}

export class MemoryStore {
  private memoryDir: string
  /** The wiki's fact ledger: memory lines that restate one of its facts
   *  are rendered as references to it (memory-context.ts). */
  private ledger: FactLedger

  /** How long a write waits for another holder of the facts lock. */
  private lockWaitMs: number

  constructor(baseDir: string = process.cwd(), opts: { lockWaitMs?: number } = {}) {
    this.lockWaitMs = opts.lockWaitMs ?? 5000
    this.memoryDir = resolve(baseDir, ".agentx/memory")
    this.ledger = new FactLedger(resolve(baseDir, ".agentx/wiki"))
    if (!existsSync(this.memoryDir)) {
      mkdirSync(this.memoryDir, { recursive: true })
    }
  }

  private filePath(agentId: string): string {
    return resolve(this.memoryDir, `${agentId}.jsonl`)
  }

  /**
   * Run `fn` holding the agent's facts lock (`<agent>.jsonl.lock`, #2117).
   * Every write takes it: an append, and every read-then-rewrite (prune,
   * review, the nightly tidy, undo). The daemon appends while the nightly
   * sweep, a separate process, rewrites; without one lock a fact appended
   * between the tidy's read and its rewrite was lost. Re-entrant within a
   * process; a holder that crashed is taken over after 30 s.
   */
  withFactsLock<T>(agentId: string, fn: () => T, opts: { waitMs?: number } = {}): T {
    return withLock(this.filePath(agentId), fn, { what: `memory facts of ${agentId}`, timeoutMs: opts.waitMs ?? this.lockWaitMs, staleMs: 30_000 })
  }

  /** Store a fact. Refuses secrets, and usage-limit, reset and hold notes
   *  (the node reports those live, #1531): returns false. Stamps the
   *  source's trust, and holds facts from external sources for review. */
  addMemory(agentId: string, fact: NewFact): boolean {
    const entry = this.makeFact(fact)
    if (!entry) return false
    this.withFactsLock(agentId, () => {
      appendFileSync(this.filePath(agentId), JSON.stringify(entry) + "\n")
      this.parsedCache.delete(this.filePath(agentId))
    })
    return true
  }

  /** A fact as it would be stored, with its trust, level and project; null
   *  when it may not be stored at all. Writes nothing. */
  makeFact(fact: NewFact, now = Date.now()): MemoryFact | null {
    if (fact.category === "secret" || containsSecret(fact.content)) return null
    if (isNodeFact(fact.content)) return null
    const trust = fact.source.trust ?? trustForChannel(fact.source.channel)
    const review = fact.review ?? initialReview(trust)
    const createdAt = new Date(now).toISOString()
    return {
      ...fact,
      source: { ...fact.source, trust },
      ...(review ? { review } : {}),
      level: fact.level ?? levelByRule(fact, createdAt),
      project: projectForFact(fact, fact.project),
      id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      createdAt,
    }
  }

  /** Parsed facts per file, valid while the file's mtime and size hold.
   *  The store is read on every turn and the file only grows, so without
   *  this each task re-parsed a hundred-kilobyte log on the event loop. */
  private parsedCache = new Map<string, { mtimeMs: number; size: number; facts: MemoryFact[] }>()

  getAll(agentId: string): MemoryFact[] {
    const file = this.filePath(agentId)
    if (!existsSync(file)) return []

    try {
      const { mtimeMs, size } = statSync(file)
      const hit = this.parsedCache.get(file)
      if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.facts.slice()
      const lines = readFileSync(file, "utf-8").split("\n").filter(l => l.trim())
      const facts = lines.map(l => {
        try { return JSON.parse(l) as MemoryFact } catch { return null }
      }).filter((m): m is MemoryFact => m !== null)
      this.parsedCache.set(file, { mtimeMs, size, facts })
      return facts.slice()
    } catch {
      return []
    }
  }

  /**
   * The facts to offer for a message. With a project in hand (`cue`):
   *   1. the best major facts of that project, whichever agent holds them;
   *   2. this agent's facts, by match to the message and the project, then
   *      level, then date. A fact about another project is left out;
   *   3. the project's other major facts, in the room that is left.
   * Without one: this agent's own facts, and nothing of other agents.
   */
  findRelevant(message: string, agentId: string, limit: number = 8, cue: RecallCue = {}): MemoryFact[] {
    const project = cue.project ?? null
    const own = this.getAll(agentId).filter(isInjectable)
    const { first: shared, rest } = project
      ? this.projectMajors(message, agentId, own, { ...cue, project })
      : { first: [], rest: [] }
    const taken = new Set(shared.map((m) => m.id))

    // BM25 over keywords + content (cached). The index holds every own
    // fact, so the cache does not change with the project in hand.
    const cachePath = resolve(this.memoryDir, `${agentId}_bm25_cache.json`)
    const scores = own.length > 0
      ? new Map(scoreAll(message, buildIndexCached(own.map(docOf), cachePath)).map((r) => [r.docIndex, r.score]))
      : new Map<number, number>()

    const open = own.flatMap((memory, i) => {
      if (taken.has(memory.id)) return []
      const of = project ? this.projectOfFact(memory) : null
      if (project && of && !sameProject(of, project)) return []
      return [{ memory, score: (scores.get(i) ?? 0) + (memory.category === "commitment" ? 1 : 0), here: sameProject(of, project) }]
    })
    const matched = rankByCue(open.filter((s) => s.score > 0 || s.here)).slice(0, limit)
    // fallback: recent
    const selected = matched.length > 0 || shared.length > 0 ? matched : open.slice(-limit).map((s) => s.memory)

    // Track access for spaced repetition (fire-and-forget)
    const ownIds = new Set(own.map((m) => m.id))
    const seen = [...shared, ...matched].filter((m) => ownIds.has(m.id)).map((m) => m.id)
    if (seen.length > 0) {
      try { this.recordAccess(agentId, seen) } catch {}
    }

    const offered = new Set(selected.map((m) => m.id))
    return [...shared, ...selected, ...rest.filter((m) => !offered.has(m.id))]
  }

  /** Major facts of the project in hand, whichever agent holds them, best
   *  match first: the ones that fit SHARED_CHARS, then the rest. The same
   *  words held twice count once. */
  private projectMajors(message: string, agentId: string, own: MemoryFact[], cue: RecallCue): { first: MemoryFact[]; rest: MemoryFact[] } {
    const byText = new Map<string, MemoryFact>()
    const offer = (m: MemoryFact) => { const k = m.content.trim().toLowerCase(); if (!byText.has(k)) byText.set(k, m) }
    for (const m of own) if (isMajor(m) && sameProject(this.projectOfFact(m), cue.project)) offer(m)
    for (const other of this.agentsWithFacts()) {
      if (other === agentId) continue
      for (const m of this.getAll(other)) {
        if (isMajor(m) && sharedWithProject(m, this.projectOfFact(m), cue)) offer(m)
      }
    }
    const facts = [...byText.values()]
    if (facts.length === 0) return { first: [], rest: [] }
    const scores = new Map(scoreAll(message, buildIndex(facts.map(docOf))).map((r) => [r.docIndex, r.score]))
    const first: MemoryFact[] = []
    const rest: MemoryFact[] = []
    let chars = 0
    for (const m of rankByCue(facts.map((memory, i) => ({ memory, score: scores.get(i) ?? 0, here: false })))) {
      // The best one is always offered, however long it is.
      if (first.length > 0 && chars + m.content.length > SHARED_CHARS) { rest.push(m); continue }
      chars += m.content.length
      first.push(m)
    }
    return { first, rest }
  }

  /** Agents with a facts file. A dotted name is a copy kept by hand. */
  agentsWithFacts(): string[] {
    try {
      return readdirSync(this.memoryDir).filter((f) => /^[A-Za-z0-9_-]+\.jsonl$/.test(f)).map((f) => f.slice(0, -".jsonl".length)).sort()
    } catch { return [] }
  }

  /** The project a stored fact is about; older facts are read by the rule
   *  new ones are saved with. */
  projectOfFact(m: MemoryFact): string | null {
    return m.project !== undefined ? m.project : projectForFact(m)
  }

  /** Set a fact's level by hand. No later run changes it. An agent cannot
   *  change a level the owner set. */
  setLevel(
    agentId: string, id: string, value: Importance, who: { source: "owner" | "agent"; by: string; reason?: string },
  ): "set" | "unknown" | "owner-set" {
    return this.withFactsLock(agentId, () => {
      const memories = this.getAll(agentId)
      const m = memories.find((f) => f.id === id)
      if (!m) return "unknown"
      if (who.source === "agent" && m.level?.source === "owner") return "owner-set"
      m.level = { value, reason: who.reason?.trim() || "set by hand", source: who.source, by: who.by, at: new Date().toISOString() }
      this.rewrite(agentId, memories)
      return "set"
    })
  }

  buildContext(memories: MemoryFact[]): string {
    return renderMemoryBlock(this.contextLines(memories))
  }

  /** The facts buildContext actually renders — the rest fall past its
   *  character budget. Trace capture records these ids, not the candidates. */
  contextFacts(memories: MemoryFact[]): MemoryFact[] {
    return this.contextLines(memories).map((l) => l.fact)
  }

  private contextLines(memories: MemoryFact[]): ContextLine[] {
    let wikiFacts: ReturnType<FactLedger["list"]> = []
    try { wikiFacts = this.ledger.list() } catch { /* no ledger: plain memory */ }
    return memoryContextLines(memories, wikiFacts)
  }

  /**
   * Record that memories were accessed (for spaced repetition tracking).
   * Runs on every turn, so it never waits for the lock (C3, #2117 review):
   * one try, and a busy lock skips this count. The wait would block the
   * daemon's event loop while the nightly tidy holds the lock.
   */
  recordAccess(agentId: string, memoryIds: string[]): void {
    if (memoryIds.length === 0) return
    try {
      this.withFactsLock(agentId, () => this.recordAccessLocked(agentId, memoryIds), { waitMs: 0 })
    } catch (e) {
      if (!(e instanceof LockBusyError)) throw e
    }
  }

  private recordAccessLocked(agentId: string, memoryIds: string[]): void {
    const memories = this.getAll(agentId)
    const idSet = new Set(memoryIds)
    let changed = false

    for (const m of memories) {
      if (idSet.has(m.id)) {
        m.accessCount = (m.accessCount || 0) + 1
        m.lastAccessed = new Date().toISOString()
        // Double the review interval (spaced repetition: 1 → 2 → 4 → 8 → 16 days)
        const currentInterval = m.intervalDays || 1
        m.intervalDays = Math.min(currentInterval * 2, 30)
        m.nextReview = new Date(Date.now() + m.intervalDays * 86400000).toISOString()
        changed = true
      }
    }

    if (changed) this.rewrite(agentId, memories)
  }

  /**
   * Get memories due for review (spaced repetition).
   * Returns facts whose nextReview date has passed or that have never been reviewed.
   */
  getDueForReview(agentId: string, limit: number = 5): MemoryFact[] {
    const memories = this.getAll(agentId).filter(isInjectable)
    const now = Date.now()

    return memories
      .filter(m => {
        // Skip task-state (ephemeral) and limit notes (the node owns them)
        if (m.category === "task-state" || isNodeFact(m.content)) return false
        // Never reviewed → due
        if (!m.nextReview) return true
        // Past review date → due
        return new Date(m.nextReview).getTime() <= now
      })
      .sort((a, b) => {
        // Prioritize: never reviewed, then oldest nextReview, then most accessed
        if (!a.nextReview && b.nextReview) return -1
        if (a.nextReview && !b.nextReview) return 1
        if (a.nextReview && b.nextReview) {
          return new Date(a.nextReview).getTime() - new Date(b.nextReview).getTime()
        }
        return (a.accessCount || 0) - (b.accessCount || 0)
      })
      .slice(0, limit)
  }

  /**
   * Build a recall prompt for memories due for review.
   * Injected into heartbeat context so the agent proactively recalls facts.
   */
  buildRecallContext(agentId: string): string {
    const due = this.getDueForReview(agentId, 5)
    if (due.length === 0) return ""

    const lines = ["[Memory Recall — facts due for review, verify they are still accurate]"]
    for (const m of due) {
      const age = Math.round((Date.now() - new Date(m.createdAt).getTime()) / 86400000)
      lines.push(`- [${m.category}] ${m.content} (${age}d old, accessed ${m.accessCount || 0}x)`)
    }
    lines.push("[If any fact is outdated, note the correction. Otherwise, acknowledge recall.]")
    return lines.join("\n")
  }

  /** Facts waiting for an operator's review, oldest first. Includes
   *  external facts stored before review existed: they have no review
   *  state, and are kept out of prompts all the same. */
  held(agentId: string): MemoryFact[] {
    return this.getAll(agentId).filter((m) =>
      m.review === "held" || (m.review === undefined && factTrust(m) === "external"))
  }

  /** Approve or reject a fact. Returns false when the id is unknown. */
  review(agentId: string, id: string, decision: "approved" | "rejected", by = "operator"): boolean {
    return this.withFactsLock(agentId, () => this.reviewLocked(agentId, id, decision, by))
  }

  private reviewLocked(agentId: string, id: string, decision: "approved" | "rejected", by: string): boolean {
    const memories = this.getAll(agentId)
    const m = memories.find((f) => f.id === id)
    if (!m) return false
    m.review = decision
    m.reviewedBy = by
    m.reviewedAt = new Date().toISOString()
    this.rewrite(agentId, memories)
    return true
  }

  /** Facts that contain a credential, stored before extraction stopped
   *  keeping them. They are never injected; `apply` also deletes them. */
  scrubSecrets(agentId: string, apply = false): number {
    return this.withFactsLock(agentId, () => {
      const memories = this.getAll(agentId)
      const keep = memories.filter((m) => m.category !== "secret" && !containsSecret(m.content))
      const removed = memories.length - keep.length
      if (apply && removed > 0) this.rewrite(agentId, keep)
      return removed
    })
  }

  /** Trust and review counts, for the CLI. */
  trustSummary(agentId: string): Record<string, number> {
    const out: Record<string, number> = {}
    for (const m of this.getAll(agentId)) {
      const key = `${factTrust(m)}${m.review ? `/${m.review}` : ""}`
      out[key] = (out[key] ?? 0) + 1
    }
    return out
  }

  /** The agent's facts file, for backups. */
  fileFor(agentId: string): string {
    return this.filePath(agentId)
  }

  /** Replace every fact of an agent. Callers back the file up first, and
   *  read the facts they pass inside `withFactsLock`. */
  rewrite(agentId: string, memories: MemoryFact[]): void {
    this.withFactsLock(agentId, () => this.rewriteLocked(agentId, memories))
  }

  private rewriteLocked(agentId: string, memories: MemoryFact[]): void {
    // Lines getAll could not parse are kept as they are, not dropped:
    // a rewrite must never lose what it did not understand.
    let unreadable: string[] = []
    try {
      unreadable = readFileSync(this.filePath(agentId), "utf-8").split("\n")
        .filter((l) => { if (!l.trim()) return false; try { JSON.parse(l); return false } catch { return true } })
    } catch { /* no file yet */ }
    const lines = [...memories.map((m) => JSON.stringify(m)), ...unreadable]
    writeFileSync(this.filePath(agentId), lines.join("\n") + (lines.length ? "\n" : ""))
    // A rewrite of the same size within one mtime tick would otherwise be
    // read back from the cache as the old facts.
    this.parsedCache.delete(this.filePath(agentId))
  }

  /**
   * Check if a substantially similar memory already exists.
   */
  hasSimilar(agentId: string, content: string, category = "fact"): boolean {
    // A lasting fact is not a repeat of a task note: the note is about to
    // expire, and the fact is what must stay.
    const note = isTaskNote({ category, content })
    const memories = this.getAll(agentId).filter((m) => note || !isTaskNote(m))
    // A newer decision is mostly the words of the older one. It is a repeat
    // only when one fact already holds every word of it, numbers included.
    if (isMajor({ category, content })) {
      const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}.,]*/gu)?.map((w) => w.replace(/[.,]+$/, "")) ?? []
      const wanted = words(content)
      return memories.some((m) => { const have = new Set(words(m.content)); return wanted.every((w) => have.has(w)) })
    }
    const contentLower = content.toLowerCase()
    const contentWords = contentLower.split(/\s+/).filter(w => w.length > 3)

    return memories.some(m => {
      const mLower = m.content.toLowerCase()
      // Check for high word overlap
      const overlap = contentWords.filter(w => mLower.includes(w)).length
      return overlap >= contentWords.length * 0.7
    })
  }

  /** The `.agentx/memory` folder: run logs and backups live under it. */
  memoryRoot(): string {
    return this.memoryDir
  }

  /**
   * Prune old/expired memories. Cap at MAX_MEMORIES per agent.
   * Each dropped fact goes in a run log first (improve/tidy.ts), so it can
   * be listed and undone, and the file is backed up. Returns the run, or
   * null when nothing was dropped (the file is then left as it is).
   */
  prune(agentId: string, now: number = Date.now()): TidyRun | null {
    return this.withFactsLock(agentId, () => this.pruneLocked(agentId, now))
  }

  private pruneLocked(agentId: string, now: number): TidyRun | null {
    const all = this.getAll(agentId)
    if (all.length === 0) return null

    const ttlMs = TASK_STATE_TTL_DAYS * 24 * 60 * 60 * 1000
    const dropped: Array<{ fact: MemoryFact; reason: string }> = []

    // Remove expired task-state memories; one raised to major by hand stays
    let memories = all.filter(m => {
      let keep = true
      if (isMajor(m)) return keep
      if (m.category === "task-state" && m.expiresAt) {
        keep = new Date(m.expiresAt).getTime() > now
      } else if (m.category === "task-state" && !m.expiresAt) {
        keep = now - new Date(m.createdAt).getTime() < ttlMs
      }
      if (!keep) dropped.push({ fact: m, reason: "expired" })
      return keep
    })

    // Cap at MAX_MEMORIES: minor facts go first, then normal ones, the
    // oldest of each first. A major fact never goes, so a store holding
    // more majors than the cap stays over it.
    const over = memories.length - MAX_MEMORIES
    if (over > 0) {
      const out = new Set(memories
        .map((fact, i) => ({ fact, i, rank: levelRank(levelOf(fact).value) }))
        .filter((x) => !isMajor(x.fact))
        .sort((a, b) => a.rank - b.rank || a.i - b.i)
        .slice(0, over).map((x) => x.fact))
      for (const fact of out) dropped.push({ fact, reason: "over-cap" })
      memories = memories.filter((m) => !out.has(m))
    }

    if (dropped.length === 0) return null
    const at = new Date(now).toISOString()
    const backup = backupFacts(this, agentId, { at, tag: "prune", keep: MAX_BACKUPS })
    const run = recordRun(this, agentId, "prune",
      dropped.map(({ fact, reason }) => ({ store: "fact" as const, action: "drop" as const, reason, before: [fact], after: null })),
      { at, backup, now })
    // rewrite keeps the lines getAll could not parse.
    this.rewrite(agentId, memories)
    return run
  }
}
