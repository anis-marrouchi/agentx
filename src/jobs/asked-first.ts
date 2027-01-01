import type Database from "better-sqlite3"
import { storedOrigin, type RootInitiator } from "@/a2a/initiator"
import type { JobRecord } from "./store"

// --- Who asked first, for a job (#3331) ---
//
// The first asker of a chain is a person or an agent, taken from the
// origin record the row keeps (#3341). Rows older than that use the
// hand-off root (`handoffs.root_json`) that the job key `job-<dlg id>`
// points at. A job that is not a hand-off walks `parentId` up to one. The
// owner's own turn is a first-hand record of the owner. Anything else is
// "not recorded": it never falls back to the last hop's requester.

export interface AskedFirst {
  kind: "person" | "agent"
  name: string
}

export interface AskedFirstDeps {
  job: (id: string) => JobRecord | null
  /** The root of a hand-off by its delegation id. */
  handoffRoot: (dlgId: string) => RootInitiator | null
}

const HANDOFF_JOB = "job-"
const MAX_HOPS = 20

/** Name and kind of a stamped root. A person is named by the known person
 *  first, then the sender; an agent by its id. Null when it names no one. */
export function askedFirstOfRoot(root: RootInitiator): AskedFirst | null {
  const clean = (s: string | undefined) => s?.trim().replace(/^agent:/, "") || ""
  if (root.kind === "human") {
    const name = clean(root.person) || clean(root.sender)
    return name ? { kind: "person", name } : null
  }
  const name = clean(root.agentId) || clean(root.sender)
  return name ? { kind: "agent", name } : null
}

export function askedFirstOf(start: JobRecord, deps: AskedFirstDeps): AskedFirst | null {
  const seen = new Set<string>()
  let job: JobRecord | null = start
  for (let hop = 0; job && hop < MAX_HOPS && !seen.has(job.id); hop++) {
    seen.add(job.id)
    const own = job.origin ? askedFirstOfRoot(job.origin) : null
    if (own) return own
    if (job.id.startsWith(HANDOFF_JOB)) {
      const root = deps.handoffRoot(job.id.slice(HANDOFF_JOB.length))
      const named = root ? askedFirstOfRoot(root) : null
      if (named) return named
    }
    if (!job.parentId) break
    job = deps.job(job.parentId)
  }
  // The top of the walk is the owner's own turn: the owner asked. A promise
  // with no parent is no such turn (its door reads "owner" only because
  // the column is empty): it says not recorded.
  if (job?.ownerRequest && job.door === "owner" && !job.parentId && !job.id.startsWith("prm-")) return { kind: "person", name: job.requester ?? "owner" }
  return null
}

/** The hand-off roots as the `handoffs` table keeps them. A table that is
 *  missing or a row that cannot be read is "no root", never an error. */
export function handoffRootReader(db: Database.Database): (dlgId: string) => RootInitiator | null {
  return (dlgId) => {
    try {
      const r = db.prepare("SELECT root_json FROM handoffs WHERE id = ?").get(dlgId) as { root_json: string | null } | undefined
      return storedOrigin(r?.root_json)
    } catch {
      return null
    }
  }
}

// --- The chain of an item, read when it is opened (#3341) ---

/** An item's origin in full: who asked first and where, the chain's root
 *  id, and each pair of hands from the first asker to this item. */
export interface OriginView {
  askedFirst: AskedFirst | null
  channel: string | null
  rootId: string | null
  chain: AskedFirst[]
}

/** The chain is read from the parent links: each hand-off names the agent
 *  that handed on and the one that got it. With no record of the first
 *  asker it starts at the first hand-off known. */
export function originViewOf(start: JobRecord, deps: AskedFirstDeps): OriginView {
  const line: JobRecord[] = []
  for (let job: JobRecord | null = start; job && line.length < MAX_HOPS && !line.some((j) => j.id === job!.id); job = job.parentId ? deps.job(job.parentId) : null) line.unshift(job)
  let root: RootInitiator | null = null
  for (const job of [...line].reverse()) {
    root = job.origin ?? (job.id.startsWith(HANDOFF_JOB) ? deps.handoffRoot(job.id.slice(HANDOFF_JOB.length)) : null)
    if (root) break
  }
  const askedFirst = askedFirstOf(start, deps)
  const chain: AskedFirst[] = askedFirst ? [askedFirst] : []
  const add = (agent: string | null | undefined) => {
    const name = agent?.trim().replace(/^agent:/, "")
    const last = chain[chain.length - 1]
    if (name && !(last?.kind === "agent" && last.name === name)) chain.push({ kind: "agent", name })
  }
  for (const job of line) {
    if (job.door === "a2a") add(job.requester)
    add(job.assignee)
  }
  return { askedFirst, channel: root?.channel ?? null, rootId: root?.id ?? null, chain }
}
