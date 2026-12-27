import type { EventSubscription } from "@/daemon/config"
import type { EventEnvelope } from "./envelope"
import { STANDARD_EVENTS } from "./standard"
import { INCIDENT_EVENTS } from "@/incidents/sensors"
import { BATTERY_EVENTS } from "@/sensors/levels"

// --- What the Events page lists besides the history (#3096) ---
//
//   EVENT_CATALOG     every event kind the bus publishes, on two levels:
//                     AgentX and the mesh (daemon, workflows, peers), and
//                     the agents (their turns, situations, named events).
//   seenTypes()       how often each kind/type is in this machine's ring.
//   nodeListeners()   this machine's subscriptions, cut to the fields that
//                     say what is listened to: no wake prompt is sent.
//   listenerScope()   whole mesh, this machine, or the machines named.

export type EventLevel = "mesh" | "agent"

export interface CatalogKind {
  kind: string
  level: EventLevel
  /** What it covers, in one plain line. */
  about: string
  /** Named events of this kind every agent agrees on (custom only). */
  names?: Array<{ name: string; when: string }>
}

export const EVENT_CATALOG: readonly CatalogKind[] = [
  { kind: "announce", level: "mesh", about: "a mesh announcement (agentx announce)" },
  { kind: "mesh", level: "mesh", about: "a peer machine was lost, came back, or changed its skills" },
  { kind: "run", level: "mesh", about: "a workflow run moved: created, a step ok or failed, paused, completed" },
  { kind: "task", level: "mesh", about: "a workflow task was created, submitted or cancelled" },
  { kind: "signal", level: "mesh", about: "a workflow or global signal was sent" },
  { kind: "message", level: "mesh", about: "a channel message was routed to an agent, or dropped" },
  { kind: "channel", level: "mesh", about: "a message came in or went out on a channel" },
  { kind: "status", level: "mesh", about: "daemon status" },
  { kind: "agent", level: "agent", about: "an agent's turn: queued, started, completed, session rotated" },
  { kind: "situation", level: "agent", about: "a situation an agent opened or moved" },
  { kind: "custom", level: "agent", about: "a named event an agent or a script sent (agentx events emit)", names: [...STANDARD_EVENTS.map((e) => ({ ...e })), ...INCIDENT_EVENTS.flatMap((e) => [{ name: e.name, when: `sent by the node's sensors when ${e.when}` }, { name: e.ok, when: `sent by the node's sensors when ${e.name} is back to normal` }]), ...BATTERY_EVENTS.map((e) => ({ name: e.name, when: `sent by the node's battery sensor when ${e.when}` }))] },
]

export interface SeenType {
  kind: string
  type: string
  count: number
  /** Newest time it was seen (ISO). */
  lastAt: string
}

/** Each kind/type in `events`, with how often and when last. */
export function seenTypes(events: EventEnvelope[]): SeenType[] {
  const by = new Map<string, SeenType>()
  for (const e of events) {
    const key = `${e.kind}\u0000${e.type}`
    const s = by.get(key)
    if (!s) by.set(key, { kind: e.kind, type: e.type, count: 1, lastAt: e.at })
    else { s.count++; if (e.at > s.lastAt) s.lastAt = e.at }
  }
  return [...by.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.type.localeCompare(b.type))
}

/** One subscription as the page shows it. */
export interface NodeListener {
  agentId: string
  /** The machine the agent is on. */
  node: string
  kinds: string[]
  agents?: string[]
  nodes?: string[]
  match?: string
  delivery: EventSubscription["delivery"]
  maxPerHour?: number
  maxDelayMin?: number
  /** It carries a wake prompt (the prompt itself is not sent). */
  prompt?: true
}

const MATCH_MAX = 80
const LIST_MAX = 50

/** This machine's subscriptions, every agent, in config order. */
export function nodeListeners(
  node: string,
  agents: Record<string, { subscriptions?: Array<Partial<EventSubscription> & { kinds: string[] }> }>,
): NodeListener[] {
  const out: NodeListener[] = []
  for (const [agentId, a] of Object.entries(agents ?? {})) {
    for (const s of a?.subscriptions ?? []) {
      if (!Array.isArray(s?.kinds) || s.kinds.length === 0) continue
      const l: NodeListener = { agentId, node, kinds: strings(s.kinds), delivery: s.delivery ?? "pull" }
      if (s.agents?.length) l.agents = strings(s.agents)
      if (s.nodes?.length) l.nodes = strings(s.nodes)
      if (s.match) l.match = String(s.match).slice(0, MATCH_MAX)
      if (s.maxPerHour) l.maxPerHour = s.maxPerHour
      if (s.maxDelayMin) l.maxDelayMin = s.maxDelayMin
      if (s.prompt) l.prompt = true
      out.push(l)
    }
  }
  return out
}

const strings = (xs: unknown[]): string[] => xs.slice(0, LIST_MAX).map((x) => String(x))

export type ListenerScope = { kind: "mesh" } | { kind: "machine" } | { kind: "nodes"; nodes: string[] }

/** Whole mesh when `nodes` is empty or names every known machine (the reviewer,
 *  #3096); this machine when it names only the agent's own; else the list. */
export function listenerScope(l: Pick<NodeListener, "node" | "nodes">, known: string[]): ListenerScope {
  const nodes = l.nodes ?? []
  if (nodes.length === 0) return { kind: "mesh" }
  if (known.length > 1 && known.every((n) => nodes.includes(n))) return { kind: "mesh" }
  if (nodes.length === 1 && nodes[0] === l.node) return { kind: "machine" }
  return { kind: "nodes", nodes }
}
