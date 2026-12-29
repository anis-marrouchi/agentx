import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { dirname } from "path"
import type { EventEnvelope } from "@/events/envelope"
import { matchesFilters, type SubscriptionInput } from "@/events/subscriptions"
import type { WakeRecord, WakeStatus } from "@/events/wake-journal"
import { incidentForOk, isIncidentName, type IncidentName } from "./sensors"

// --- Incidents: what a sensor raised, who has it, and what nobody has ---
//
// The ledger listens on the bus. A sensor event (sensors.ts) opens an
// incident, or adds to the open one of the same name; its `_ok` event
// closes it. Nothing is dropped: an incident stays listed until its reading
// recovers or a person closes it, whoever owns it.
//
// The owner is the agent whose `wake` or `notice` subscription matches the
// event. The owner says what it did by emitting a named event with `ref`
// set to the incident name:
//   incident.handled   fixed; the incident closes when the reading is back
//   incident.no_fix    there is no lasting fix: it shows as unhandled
// An incident is "unhandled" when nobody listens for it, when every owner's
// run for its latest event was skipped, dropped, failed or timed out (from
// the wake journal), or when an owner said no_fix. The Hub Queue view and
// `agentx incidents` list those first.
//
// The wake journal lives in memory, so a daemon restart forgets the owner's
// run. The ledger keeps the owner's last run for each open incident
// (`lastRun`, from WakeJournal.onChange). After a restart, an open incident
// whose owner's wake never finished (no record, or it was still waiting,
// held or running) is `wakeLost`: the sensor loop sends it again on its
// first round instead of waiting `repeatMinutes` (#3177).
//
// Kept in .agentx/state/incidents.json: the open ones and the last 50 closed.

export const OWNER_HANDLED = "incident.handled"
export const OWNER_NO_FIX = "incident.no_fix"
export const CLOSED_KEEP = 50
const TEXT_MAX = 280

export interface OwnerWord {
  kind: "handled" | "no_fix"
  agentId: string
  at: string
  text: string
}

export interface Incident {
  /** `<name>@<opened ISO>`. */
  id: string
  name: IncidentName
  node: string
  openedAt: string
  lastAt: string
  /** How many events it got while open. */
  count: number
  summary: string
  lastEventId: string
  closedAt?: string
  closedBy?: "recovered" | "person"
  closeText?: string
  owner?: OwnerWord
  /** The owner's last wake for `lastEventId`, as the journal last saw it. */
  lastRun?: { agentId: string; eventId: string; status: WakeStatus; reason?: string; error?: string }
}

export type IncidentStatus = "with-owner" | "handled" | "unhandled" | "closed"

export interface IncidentView extends Incident {
  status: IncidentStatus
  /** The agents that listen for it (wake or notice). */
  owners: string[]
  /** Why it is unhandled, or where the owner's run is. */
  why: string
  /** The owner's wake for the latest event ended with the daemon, not with
   *  a run: it must be sent again (#3177). */
  wakeLost?: boolean
  /** With its owner, but no run on it has started yet (#3901). */
  waiting?: boolean
}

interface Stored { open: Incident[]; closed: Incident[] }

export interface LedgerDeps {
  file: string
  agents: () => Record<string, { subscriptions?: SubscriptionInput[] }>
  journal: () => WakeRecord[]
  /** True for events this machine published (bus.isLocal). */
  isLocal?: (e: EventEnvelope) => boolean
  log: (msg: string) => void
}

const ACTED = new Set(["wake", "notice"])
const FAILED = new Set(["skipped", "dropped", "failed", "timed-out"])
/** The owner's run on it has started. */
const STARTED = new Set(["running", "ran"])
/** A run in one of these when the daemon stopped did not happen. */
const UNFINISHED = new Set(["waiting", "held", "running"])

type RunSeen = Pick<WakeRecord, "agentId" | "status" | "reason" | "error">

const cap = (s: string) => (s.length <= TEXT_MAX ? s : s.slice(0, TEXT_MAX - 1) + "…")

export class IncidentLedger {
  private open = new Map<IncidentName, Incident>()
  private closed: Incident[] = []

  constructor(private deps: LedgerDeps) {
    this.load()
  }

  /** Bus listener: call with every envelope. */
  onEvent(e: EventEnvelope): void {
    if (e.kind !== "custom") return
    // Each machine keeps its own incidents: a peer's arrive through its feed.
    if (this.deps.isLocal && !this.deps.isLocal(e)) return
    if (isIncidentName(e.type)) return this.raise(e.type, e)
    const ok = incidentForOk(e.type)
    if (ok) return this.recover(ok, e)
    if (e.type === OWNER_HANDLED || e.type === OWNER_NO_FIX) return this.ownerSaid(e)
  }

  /** WakeJournal listener: keep the owner's run for an open incident's
   *  latest event, so it survives a restart. */
  noteRun(r: WakeRecord): void {
    for (const i of this.open.values()) {
      if (i.lastEventId !== r.eventId) continue
      const prev = i.lastRun
      if (prev && prev.agentId === r.agentId && prev.eventId === r.eventId && prev.status === r.status) return
      i.lastRun = { agentId: r.agentId, eventId: r.eventId, status: r.status, ...(r.reason ? { reason: r.reason } : {}), ...(r.error ? { error: r.error } : {}) }
      this.save()
      return
    }
  }

  /** Close an open incident by hand (a person: Hub or CLI). */
  close(nameOrId: string, text: string, at = new Date().toISOString()): Incident | null {
    const inc = this.find(nameOrId)
    if (!inc) return null
    this.finish(inc, "person", at, cap(text || "closed by hand"))
    return inc
  }

  /** Open incidents first (unhandled, then with owner, then handled), then the closed ones, newest first. */
  view(): { open: IncidentView[]; closed: IncidentView[]; unhandled: number } {
    const journal = this.deps.journal()
    const agents = this.deps.agents()
    const rank: Record<IncidentStatus, number> = { unhandled: 0, "with-owner": 1, handled: 2, closed: 3 }
    const open = [...this.open.values()].map((i) => this.viewOf(i, agents, journal))
      .sort((a, b) => rank[a.status] - rank[b.status] || a.openedAt.localeCompare(b.openedAt))
    const closed = [...this.closed].reverse().map((i) => ({ ...i, status: "closed" as const, owners: ownersOf(i.name, i.node, agents), why: i.closeText ?? i.closedBy ?? "" }))
    return { open, closed, unhandled: open.filter((i) => i.status === "unhandled").length }
  }

  private viewOf(i: Incident, agents: Record<string, { subscriptions?: SubscriptionInput[] }>, journal: WakeRecord[]): IncidentView {
    const owners = ownersOf(i.name, i.node, agents)
    const base = { ...i, owners }
    if (i.owner?.kind === "no_fix") return { ...base, status: "unhandled", why: `${i.owner.agentId} has no lasting fix: ${i.owner.text}` }
    if (owners.length === 0) return { ...base, status: "unhandled", why: `no agent listens for ${i.name}` }
    if (i.owner?.kind === "handled") return { ...base, status: "handled", why: `${i.owner.agentId}: ${i.owner.text}` }
    const live: RunSeen[] = owners.map((a) => journal.find((r) => r.agentId === a && r.eventId === i.lastEventId)).filter((r): r is WakeRecord => !!r)
    // Nothing in this daemon's journal: the run, if any, was before a restart.
    const stored = live.length === 0 && i.lastRun && i.lastRun.eventId === i.lastEventId && owners.includes(i.lastRun.agentId) ? i.lastRun : undefined
    const known: RunSeen[] = live.length ? live : stored && !UNFINISHED.has(stored.status) ? [stored] : []
    const all = live.length ? owners.length : 1
    if (known.length > 0 && known.length === all && known.every((r) => FAILED.has(r.status))) {
      const r = known[0]
      return { ...base, status: "unhandled", why: `${r.agentId}'s run ${r.status}${r.reason ? `: ${r.reason}` : r.error ? `: ${r.error}` : ""}` }
    }
    const started = known.find((r) => STARTED.has(r.status))
    const going = started ?? known.find((r) => !FAILED.has(r.status))
    if (going) return { ...base, status: "with-owner", ...(started ? {} : { waiting: true }), why: `${going.agentId}: ${going.status}${stored ? " (before the daemon restarted)" : ""}` }
    if (known.length > 0) return { ...base, status: "with-owner", waiting: true, why: `${known[0].agentId}: ${known[0].status}` }
    return { ...base, status: "with-owner", waiting: true, wakeLost: true, why: stored
      ? `${stored.agentId}'s run was ${stored.status} when the daemon restarted: waking it again`
      : `${owners.join(", ")}: no run record (the daemon restarted since): waking it again` }
  }

  private find(nameOrId: string): Incident | undefined {
    for (const i of this.open.values()) if (i.id === nameOrId || i.name === nameOrId) return i
    return undefined
  }

  private raise(name: IncidentName, e: EventEnvelope): void {
    const cur = this.open.get(name)
    if (cur) {
      cur.count++
      cur.lastAt = e.at
      cur.summary = cap(e.summary)
      cur.lastEventId = e.id
      // A new reading after the owner said "handled" means it did not hold.
      if (cur.owner?.kind === "handled") delete cur.owner
    } else {
      this.open.set(name, { id: `${name}@${e.at}`, name, node: e.node, openedAt: e.at, lastAt: e.at, count: 1, summary: cap(e.summary), lastEventId: e.id })
    }
    this.save()
  }

  private recover(name: IncidentName, e: EventEnvelope): void {
    const cur = this.open.get(name)
    if (!cur) return
    this.finish(cur, "recovered", e.at, cap(e.summary))
  }

  private ownerSaid(e: EventEnvelope): void {
    const ref = e.ref?.trim()
    if (!ref || !e.agentId) return
    const cur = this.find(ref)
    if (!cur) return
    cur.owner = { kind: e.type === OWNER_NO_FIX ? "no_fix" : "handled", agentId: e.agentId, at: e.at, text: cap(e.summary) }
    this.save()
  }

  private finish(inc: Incident, by: "recovered" | "person", at: string, text: string): void {
    this.open.delete(inc.name)
    inc.closedAt = at
    inc.closedBy = by
    inc.closeText = text
    this.closed.push(inc)
    if (this.closed.length > CLOSED_KEEP) this.closed.splice(0, this.closed.length - CLOSED_KEEP)
    this.save()
  }

  private load(): void {
    try {
      if (!existsSync(this.deps.file)) return
      const s = JSON.parse(readFileSync(this.deps.file, "utf-8")) as Partial<Stored>
      for (const i of s.open ?? []) if (isIncidentName(i?.name)) this.open.set(i.name, i)
      this.closed = (s.closed ?? []).filter((i) => isIncidentName(i?.name)).slice(-CLOSED_KEEP)
    } catch (e: any) {
      this.deps.log(`[incidents] could not read ${this.deps.file}: ${e?.message ?? e}`)
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.deps.file), { recursive: true })
      const tmp = `${this.deps.file}.tmp`
      writeFileSync(tmp, JSON.stringify({ open: [...this.open.values()], closed: this.closed } satisfies Stored, null, 2))
      renameSync(tmp, this.deps.file)
    } catch (e: any) {
      this.deps.log(`[incidents] not saved: ${e?.message ?? e}`)
    }
  }
}

/** The agents whose wake or notice subscription matches an incident event. */
export function ownersOf(name: string, node: string, agents: Record<string, { subscriptions?: SubscriptionInput[] }>): string[] {
  const probe: EventEnvelope = { id: "probe", rootId: "probe", node, kind: "custom", type: name, at: new Date(0).toISOString(), summary: name }
  const out: string[] = []
  for (const [id, a] of Object.entries(agents ?? {})) {
    if ((a?.subscriptions ?? []).some((s) => ACTED.has(s.delivery ?? "pull") && matchesFilters(s, probe))) out.push(id)
  }
  return out
}
