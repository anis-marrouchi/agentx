import type { ListenerRow } from "./listeners"

// Kept apart from listeners.ts so the MCP server can print a listener
// without loading the config schema.

/** One line per listener, for agentx_listen list. */
export function listenerLine(l: ListenerRow): string {
  const flags = [l.delivery, l.locked ? "locked (agentx.json)" : null, l.paused ? "paused" : null].filter(Boolean).join(", ")
  const filters = [
    l.refs?.length ? `refs ${l.refs.join(", ")}` : null,
    l.agents?.length ? `from ${l.agents.join(", ")}` : null,
    l.nodes?.length ? `nodes ${l.nodes.join(", ")}` : null,
    l.match ? `summary has "${l.match}"` : null,
  ].filter(Boolean).join("; ")
  return `- ${l.id}: ${l.kinds.join(", ")}${filters ? ` (${filters})` : ""} [${flags}]${l.why ? ` — ${l.why}` : ""}${l.number ? ` (number: ${l.number})` : ""}`
}
