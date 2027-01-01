// --- Event names only the daemon may send (#3194 S1) ---
//
// An agent that waits on one of these is woken by it, so it has to be
// true: `agentx events emit`, the agentx_emit tool and POST /events refuse
// them. The daemon's own senders pass `system: true` to publishNamedEvent,
// in process; no request can. `job.done` and `job.blocked` stay open: they
// are what an agent says about its own work.

const RESERVED_PREFIXES = ["machine.", "sensor.", "feed:", "signal.", "issue.", "mr.", "handoff.", "agentx.tuning."]
const RESERVED_NAMES = new Set([
  "job.state", "pr.merge_ready", "pr.commented", "pr.reviewed",
  "program.memory_high", "program.memory_ok",
  "session.limit", "session.limit_ok",
  "queue.held", "queue.held_ok",
  "channel.down", "channel.down_ok",
])

export function isReservedEventName(name: string): boolean {
  const n = name.toLowerCase()
  return RESERVED_NAMES.has(n) || RESERVED_PREFIXES.some((p) => n.startsWith(p))
}
