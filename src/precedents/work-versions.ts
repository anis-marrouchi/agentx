import type Database from "better-sqlite3"
import type { VersionRef } from "./version-ref"

// --- Which version the owner was shown, and what they said (#3727) ---
//
// One row per version of a piece of work. An answer comes from an approval
// card that names the version, or from the owner's own recorded words
// (versions-api.ts), never from a comment.

export type VersionState = "shown" | "approved" | "refused"

export interface WorkVersion extends VersionRef {
  id: number
  maker: string
  /** Null when only the answer was recorded. */
  shownAt: number | null
  state: VersionState
  /** The owner's words, and where and when they were said. */
  words: string | null
  saidWhere: string | null
  saidAt: number | null
  /** The approval card that carried it. */
  card: string | null
}

export interface VersionAnswer extends VersionRef {
  maker: string
  approved: boolean
  words: string
  saidWhere: string
  saidAt: number
  card?: string
}

export function ensureWorkVersionTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      work TEXT NOT NULL,
      link TEXT NOT NULL,
      hash TEXT NOT NULL,
      maker TEXT NOT NULL,
      shown_at INTEGER,
      state TEXT NOT NULL DEFAULT 'shown',
      words TEXT,
      said_where TEXT,
      said_at INTEGER,
      card TEXT,
      UNIQUE(work, hash)
    );
  `)
}

const versionOf = (r: any): WorkVersion => ({
  id: r.id, work: r.work, link: r.link, hash: r.hash, maker: r.maker, shownAt: r.shown_at, state: r.state,
  words: r.words, saidWhere: r.said_where, saidAt: r.said_at, card: r.card,
})

export class WorkVersionStore {
  constructor(private db: Database.Database) {
    ensureWorkVersionTable(db)
  }

  /** The version was put in front of the owner. Shown again after an
   *  answer, it keeps that answer: it is the same version. */
  shown(v: VersionRef & { maker: string; at: number; card?: string }): WorkVersion {
    this.db.prepare(`
      INSERT INTO work_versions (work, link, hash, maker, shown_at, card) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(work, hash) DO UPDATE SET link = excluded.link, card = COALESCE(excluded.card, card),
        shown_at = MAX(COALESCE(shown_at, 0), excluded.shown_at)
    `).run(v.work, v.link, v.hash, v.maker, v.at, v.card ?? null)
    return this.get(v.work, v.hash)!
  }

  /** The owner's answer. The last one said wins, whatever order they come in. */
  answer(a: VersionAnswer): WorkVersion {
    this.db.prepare(`
      INSERT INTO work_versions (work, link, hash, maker, state, words, said_where, said_at, card) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(work, hash) DO UPDATE SET state = excluded.state, words = excluded.words, said_where = excluded.said_where,
        said_at = excluded.said_at, card = excluded.card
      WHERE said_at IS NULL OR excluded.said_at >= said_at
    `).run(a.work, a.link, a.hash, a.maker, a.approved ? "approved" : "refused", a.words, a.saidWhere, a.saidAt, a.card ?? null)
    return this.get(a.work, a.hash)!
  }

  get(work: string, hash: string): WorkVersion | null {
    const row = this.db.prepare("SELECT * FROM work_versions WHERE work = ? AND hash = ?").get(work, hash)
    return row ? versionOf(row) : null
  }

  /** All versions of these work items, the last shown or answered first. */
  of(works: readonly string[]): WorkVersion[] {
    if (!works.length) return []
    const rows = this.db.prepare(`
      SELECT * FROM work_versions WHERE work IN (${works.map(() => "?").join(", ")})
      ORDER BY MAX(COALESCE(shown_at, 0), COALESCE(said_at, 0)) DESC, id DESC
    `).all(...works)
    return rows.map(versionOf)
  }

  /** What is on record for these exact versions, under whatever work item. */
  withHash(hashes: readonly string[]): WorkVersion[] {
    if (!hashes.length) return []
    return this.db.prepare(`SELECT * FROM work_versions WHERE hash IN (${hashes.map(() => "?").join(", ")})`).all(...hashes).map(versionOf)
  }

  /** The versions that wait for an answer: shown after the last one. */
  waiting(work: string): WorkVersion[] {
    const all = this.of([work])
    const lastAnswer = Math.max(0, ...all.map((v) => v.saidAt ?? 0))
    return all.filter((v) => v.state === "shown" && (v.shownAt ?? 0) > lastAnswer)
  }
}
