import type Database from "better-sqlite3"
import { eventSubscriptionSchema } from "@/daemon/config"
import type { SubscriptionInput } from "./subscriptions"

// --- Standing listeners, one SQLite table (#3194 B3) ---
//
// An agent's standing listeners live in one table, `listeners`:
//   source 'agent'   added by the agent itself with `agentx_listen`;
//   source 'config'  `agents.<id>.subscriptions` from agentx.json, copied
//                    in at start and on every reload (a reload replaces
//                    only these rows). They are `locked`: agentx_listen
//                    cannot remove or pause them.
// A job's or a workflow's wait is not stored here: it is read from the job
// row or the paused run (events/job-listeners.ts), so nothing can be left
// behind when the job moves.
//
// The waker (events/wake.ts) reads the 'agent' rows as its second source
// of subscriptions; the 'config' rows reach it from the config itself, as
// before, so no listener is matched twice. The 'config' copy is what
// `agentx_listen list` and the Hub show.

export type ListenerSource = "agent" | "config"

export interface ListenerRow extends SubscriptionInput {
  agentId: string
  id: string
  /** Why the agent listens: shown with the listener and in the woken run. */
  why: string | null
  /** The tracked number that shows the listener is still useful (R5 jobs). */
  number: string | null
  paused: boolean
  locked: boolean
  source: ListenerSource
  createdAt: number
  updatedAt: number
}

export interface ListenerInput {
  id?: string
  kinds: string[]
  refs?: string[]
  agents?: string[]
  nodes?: string[]
  match?: string
  delivery?: "pull" | "digest" | "notice" | "wake"
  prompt?: string
  maxPerHour?: number
  maxDelayMin?: number
  why?: string
  number?: string
}

/** Rows one agent may add itself. */
export const AGENT_LISTENER_MAX = 20
const ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/
const WHY_MAX = 300

export function ensureListenersTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS listeners (
      agent_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kinds TEXT NOT NULL,
      refs TEXT,
      agents TEXT,
      nodes TEXT,
      match TEXT,
      delivery TEXT NOT NULL DEFAULT 'pull',
      prompt TEXT,
      max_per_hour INTEGER,
      max_delay_min INTEGER,
      why TEXT,
      number TEXT,
      paused INTEGER NOT NULL DEFAULT 0,
      locked INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'agent',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (agent_id, id)
    );
  `)
}

const list = (v: unknown): string[] | undefined => {
  if (typeof v !== "string" || !v) return undefined
  try {
    const a = JSON.parse(v)
    return Array.isArray(a) && a.length ? a.map(String) : undefined
  } catch {
    return undefined
  }
}
const json = (a: string[] | undefined) => (a?.length ? JSON.stringify(a) : null)

function toRow(r: any): ListenerRow {
  return {
    agentId: r.agent_id, id: r.id,
    kinds: list(r.kinds) ?? [],
    ...(list(r.refs) ? { refs: list(r.refs) } : {}),
    ...(list(r.agents) ? { agents: list(r.agents) } : {}),
    ...(list(r.nodes) ? { nodes: list(r.nodes) } : {}),
    ...(r.match ? { match: r.match } : {}),
    delivery: r.delivery,
    ...(r.prompt ? { prompt: r.prompt } : {}),
    ...(r.max_per_hour ? { maxPerHour: r.max_per_hour } : {}),
    ...(r.max_delay_min ? { maxDelayMin: r.max_delay_min } : {}),
    why: r.why ?? null, number: r.number ?? null,
    paused: !!r.paused, locked: !!r.locked, source: r.source === "config" ? "config" : "agent",
    createdAt: r.created_at, updatedAt: r.updated_at,
  }
}

export type ListenResult<T> = { ok: true; value: T } | { ok: false; error: string }

export class ListenerStore {
  constructor(private db: Database.Database, private now: () => number = Date.now) {
    ensureListenersTable(db)
  }

  /** Every row of one agent, config rows first. */
  list(agentId: string): ListenerRow[] {
    return (this.db.prepare("SELECT * FROM listeners WHERE agent_id = ? ORDER BY source = 'agent', created_at, id").all(agentId) as any[]).map(toRow)
  }

  /** The rows the waker reads as its second source: added by an agent,
   *  not paused, for agents that exist. One read for all agents. */
  active(): Map<string, ListenerRow[]> {
    const out = new Map<string, ListenerRow[]>()
    for (const r of this.db.prepare("SELECT * FROM listeners WHERE source = 'agent' AND paused = 0 ORDER BY created_at, id").all() as any[]) {
      const row = toRow(r)
      out.set(row.agentId, [...(out.get(row.agentId) ?? []), row])
    }
    return out
  }

  /** Add (or replace, by id) a listener of the agent's own. */
  add(agentId: string, input: ListenerInput): ListenResult<ListenerRow> {
    const parsed = eventSubscriptionSchema.safeParse({
      kinds: input.kinds, refs: input.refs, agents: input.agents, nodes: input.nodes, match: input.match,
      delivery: input.delivery ?? "wake", maxPerHour: input.maxPerHour, prompt: input.prompt, maxDelayMin: input.maxDelayMin,
    })
    if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }
    const sub = parsed.data
    // A run for every event on the node is never what an agent means.
    if (sub.delivery === "wake" && sub.kinds.includes("*") && !sub.refs?.length && !sub.agents?.length) {
      return { ok: false, error: "a wake listener on every event (`*`) needs refs or agents to narrow it" }
    }
    // Unnamed: named after its kinds (`*` reads `all`).
    const id = (input.id ?? sub.kinds.map((k) => (k === "*" ? "all" : k)).join("+").replace(/[^a-z0-9._:-]+/gi, "-"))
      .trim().toLowerCase().slice(0, 64)
    if (!ID_RE.test(id)) return { ok: false, error: `id: 1-64 of a-z 0-9 . _ : - (got "${input.id ?? id}")` }
    // `config:N` ids are agentx.json rows; syncConfig would overwrite one.
    if (id.startsWith("config:")) return { ok: false, error: `ids starting "config:" are kept for agentx.json listeners; pick another id` }
    const existing = this.get(agentId, id)
    if (existing?.locked) return { ok: false, error: `${id} comes from agentx.json and is locked; DevOps changes it there` }
    if (!existing) {
      const n = (this.db.prepare("SELECT COUNT(*) AS n FROM listeners WHERE agent_id = ? AND source = 'agent'").get(agentId) as { n: number }).n
      if (n >= AGENT_LISTENER_MAX) return { ok: false, error: `${agentId} has ${n} listeners, the most an agent may add; remove one first` }
    }
    const t = this.now()
    this.db.prepare(`
      INSERT INTO listeners (agent_id, id, kinds, refs, agents, nodes, match, delivery, prompt, max_per_hour, max_delay_min, why, number, paused, locked, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'agent', ?, ?)
      ON CONFLICT(agent_id, id) DO UPDATE SET kinds = excluded.kinds, refs = excluded.refs, agents = excluded.agents, nodes = excluded.nodes,
        match = excluded.match, delivery = excluded.delivery, prompt = excluded.prompt, max_per_hour = excluded.max_per_hour,
        max_delay_min = excluded.max_delay_min, why = excluded.why, number = excluded.number, paused = 0, updated_at = excluded.updated_at
    `).run(
      agentId, id, JSON.stringify(sub.kinds), json(sub.refs), json(sub.agents), json(sub.nodes), sub.match ?? null, sub.delivery,
      sub.prompt ?? null, sub.maxPerHour ?? null, sub.maxDelayMin ?? null,
      input.why?.trim() ? input.why.trim().slice(0, WHY_MAX) : null, input.number?.trim() || null, t, t,
    )
    return { ok: true, value: this.get(agentId, id)! }
  }

  /** Remove one of the agent's own listeners. */
  remove(agentId: string, id: string): ListenResult<ListenerRow> {
    const row = this.get(agentId, id)
    if (!row) return { ok: false, error: `${agentId} has no listener ${id}` }
    if (row.locked) return { ok: false, error: `${id} comes from agentx.json and is locked; DevOps changes it there` }
    this.db.prepare("DELETE FROM listeners WHERE agent_id = ? AND id = ? AND locked = 0").run(agentId, id)
    return { ok: true, value: row }
  }

  /** Pause or resume one of the agent's own listeners. */
  setPaused(agentId: string, id: string, paused: boolean): ListenResult<ListenerRow> {
    const row = this.get(agentId, id)
    if (!row) return { ok: false, error: `${agentId} has no listener ${id}` }
    if (row.locked) return { ok: false, error: `${id} comes from agentx.json and is locked; DevOps changes it there` }
    this.db.prepare("UPDATE listeners SET paused = ?, updated_at = ? WHERE agent_id = ? AND id = ?").run(paused ? 1 : 0, this.now(), agentId, id)
    return { ok: true, value: this.get(agentId, id)! }
  }

  /** Copy `agents.<id>.subscriptions` in as locked 'config' rows. Only the
   *  'config' rows are replaced; an agent's own rows stay. */
  syncConfig(agents: Record<string, { subscriptions?: SubscriptionInput[] }>): number {
    const t = this.now()
    const insert = this.db.prepare(`
      INSERT OR REPLACE INTO listeners (agent_id, id, kinds, refs, agents, nodes, match, delivery, prompt, max_per_hour, max_delay_min, why, number, paused, locked, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, 1, 'config', ?, ?)
    `)
    let n = 0
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM listeners WHERE source = 'config'").run()
      for (const [agentId, def] of Object.entries(agents)) {
        ;(def.subscriptions ?? []).forEach((s, i) => {
          insert.run(agentId, `config:${i}`, JSON.stringify(s.kinds), json(s.refs), json(s.agents), json(s.nodes), s.match ?? null,
            s.delivery ?? "pull", s.prompt ?? null, s.maxPerHour ?? null, s.maxDelayMin ?? null, t, t)
          n++
        })
      }
    })()
    return n
  }

  private get(agentId: string, id: string): ListenerRow | undefined {
    const r = this.db.prepare("SELECT * FROM listeners WHERE agent_id = ? AND id = ?").get(agentId, id)
    return r ? toRow(r) : undefined
  }
}

export { listenerLine } from "./listener-line"
