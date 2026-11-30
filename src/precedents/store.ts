import type Database from "better-sqlite3"

// --- Precedent cards (#2619) ---
//
// One line per decision AgentX already took: a merged PR, a closed request,
// a founding rule. The daemon writes them itself, on the merge or close, and
// a sweep fills any it missed while it was down. New briefs are shown the
// cards of the same area (brief.ts). This store is the source of truth; the
// repo copy under docs/precedents/ is an export (export.ts).

export const CARD_KINDS = ["pr", "request", "rule"] as const
export type CardKind = (typeof CARD_KINDS)[number]

export interface PrecedentCard {
  id: number
  kind: CardKind
  /** `owner/repo#12` for a PR, the request id, `rule:<slug>` for a rule.
   *  Unique with `kind`: writing the same card twice changes nothing. */
  ref: string
  link: string
  /** The decision, in one line. */
  decision: string
  areas: string[]
  paths: string[]
  project: string | null
  at: number
  /** A later card that replaces this one (curation, #2619 item 3). */
  replacedBy: string | null
}

export type NewCard = Omit<PrecedentCard, "id" | "replacedBy">

/** An open issue, kept so a brief can link the open work of its area. */
export interface OpenIssue { repo: string; number: number; title: string; areas: string[]; link: string }

/** One brief that was shown cards: what was attached and linked. */
export interface AttachRow { brief: string; project: string | null; cards: string[]; issues: string[]; namedClosed: number; at: number }

const DECISION_MAX = 300

export function ensurePrecedentTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS precedents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      link TEXT NOT NULL,
      decision TEXT NOT NULL,
      areas TEXT NOT NULL DEFAULT '[]',
      paths TEXT NOT NULL DEFAULT '[]',
      project TEXT,
      at INTEGER NOT NULL,
      replaced_by TEXT,
      UNIQUE(kind, ref)
    );
    CREATE INDEX IF NOT EXISTS precedents_at ON precedents(at);
    CREATE TABLE IF NOT EXISTS precedent_open_issues (
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT NOT NULL,
      areas TEXT NOT NULL DEFAULT '[]',
      link TEXT NOT NULL,
      PRIMARY KEY (repo, number)
    );
    CREATE TABLE IF NOT EXISTS precedent_attach (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      brief TEXT NOT NULL,
      project TEXT,
      cards TEXT NOT NULL,
      issues TEXT NOT NULL,
      named_closed INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS precedent_attach_at ON precedent_attach(at);
    CREATE TABLE IF NOT EXISTS precedent_rule_cites (
      key TEXT PRIMARY KEY,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      rules TEXT NOT NULL,
      at INTEGER NOT NULL
    );
  `)
}

const list = (raw: unknown): string[] => {
  try { const v = JSON.parse(String(raw ?? "[]")); return Array.isArray(v) ? v.map(String) : [] } catch { return [] }
}

function toCard(r: any): PrecedentCard {
  return {
    id: r.id, kind: r.kind, ref: r.ref, link: r.link, decision: r.decision, areas: list(r.areas), paths: list(r.paths),
    project: r.project ?? null, at: r.at, replacedBy: r.replaced_by ?? null,
  }
}

export class PrecedentStore {
  constructor(private db: Database.Database) { ensurePrecedentTables(db) }

  /** Writes the card once. True when it is new. */
  add(card: NewCard): boolean {
    const decision = card.decision.replace(/\s+/g, " ").trim().slice(0, DECISION_MAX)
    if (!decision || !card.ref) return false
    return this.db.prepare(
      `INSERT OR IGNORE INTO precedents (kind, ref, link, decision, areas, paths, project, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(card.kind, card.ref, card.link, decision, JSON.stringify(card.areas), JSON.stringify(card.paths.slice(0, 200)), card.project, card.at).changes > 0
  }

  has(kind: CardKind, ref: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM precedents WHERE kind = ? AND ref = ?").get(kind, ref)
  }

  count(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM precedents").get() as { n: number }).n
  }

  /** The time of the newest card of a kind, or null with none. */
  newest(kind: CardKind): number | null {
    return (this.db.prepare("SELECT MAX(at) AS at FROM precedents WHERE kind = ?").get(kind) as { at: number | null }).at ?? null
  }

  /** The time of the newest card of a kind in one project, or null. */
  newestFor(kind: CardKind, project: string): number | null {
    return (this.db.prepare("SELECT MAX(at) AS at FROM precedents WHERE kind = ? AND project = ?").get(kind, project) as { at: number | null }).at ?? null
  }

  /** Cards still in force (not replaced), newest first. */
  all(opts: { kinds?: readonly CardKind[]; since?: number } = {}): PrecedentCard[] {
    const kinds = opts.kinds ?? CARD_KINDS
    return this.db.prepare(
      `SELECT * FROM precedents WHERE replaced_by IS NULL AND kind IN (${kinds.map(() => "?").join(",")}) AND at >= ? ORDER BY at DESC, id DESC`,
    ).all(...kinds, opts.since ?? 0).map(toCard)
  }

  // --- Open issues ---

  setOpenIssue(issue: OpenIssue): void {
    this.db.prepare(
      `INSERT INTO precedent_open_issues (repo, number, title, areas, link) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(repo, number) DO UPDATE SET title = excluded.title, areas = excluded.areas, link = excluded.link`,
    ).run(issue.repo, issue.number, issue.title, JSON.stringify(issue.areas), issue.link)
  }

  closeIssue(repo: string, number: number): void {
    this.db.prepare("DELETE FROM precedent_open_issues WHERE repo = ? AND number = ?").run(repo, number)
  }

  /** Replaces the open issues of a repo with a fresh listing. */
  replaceOpenIssues(repo: string, issues: readonly OpenIssue[]): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM precedent_open_issues WHERE repo = ?").run(repo)
      for (const i of issues) this.setOpenIssue(i)
    })()
  }

  openIssues(repo: string): OpenIssue[] {
    return this.db.prepare("SELECT * FROM precedent_open_issues WHERE repo = ? ORDER BY number DESC").all(repo)
      .map((r: any) => ({ repo: r.repo, number: r.number, title: r.title, areas: list(r.areas), link: r.link }))
  }

  // --- What was attached, and rule cites (for the weekly counts) ---

  logAttach(row: AttachRow): void {
    this.db.prepare("INSERT INTO precedent_attach (brief, project, cards, issues, named_closed, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.brief, row.project, JSON.stringify(row.cards), JSON.stringify(row.issues), row.namedClosed, row.at)
  }

  attaches(since: number): AttachRow[] {
    return this.db.prepare("SELECT * FROM precedent_attach WHERE at >= ? ORDER BY at").all(since)
      .map((r: any) => ({ brief: r.brief, project: r.project ?? null, cards: list(r.cards), issues: list(r.issues), namedClosed: r.named_closed, at: r.at }))
  }

  /** A review or comment that failed a change on a founding rule. Once
   *  per `key` (the comment or review id). */
  addRuleCite(key: string, repo: string, number: number, rules: readonly string[], at: number): void {
    this.db.prepare("INSERT OR IGNORE INTO precedent_rule_cites (key, repo, number, rules, at) VALUES (?, ?, ?, ?, ?)")
      .run(key, repo, number, JSON.stringify(rules), at)
  }

  ruleCites(since: number): Array<{ repo: string; number: number; rules: string[]; at: number }> {
    return this.db.prepare("SELECT * FROM precedent_rule_cites WHERE at >= ? ORDER BY at").all(since)
      .map((r: any) => ({ repo: r.repo, number: r.number, rules: list(r.rules), at: r.at }))
  }
}
