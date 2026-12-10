import type { IncidentView } from "./ledger"

// --- `agentx incidents` and the tail of `agentx queue`, as text ---

export interface IncidentsReply { open: IncidentView[]; closed: IncidentView[]; unhandled: number }

const when = (iso: string) => iso.slice(0, 16).replace("T", " ")

const LABEL: Record<IncidentView["status"], string> = {
  unhandled: "UNHANDLED",
  "with-owner": "with owner",
  handled: "handled",
  closed: "closed",
}

export function incidentLine(i: IncidentView): string {
  const owners = i.owners.length ? i.owners.join(", ") : "nobody"
  const times = i.count > 1 ? `, ${i.count} times since ${when(i.openedAt)}` : `, since ${when(i.openedAt)}`
  return `${LABEL[i.status].padEnd(10)} ${i.name}: ${i.summary}${times}. Owner: ${owners}. ${i.why}`
}

/** Open incidents, unhandled first; `closed` adds the last closed ones. */
export function formatIncidents(r: IncidentsReply, opts: { closed?: number } = {}): string {
  const lines: string[] = []
  lines.push(r.open.length ? `Incidents: ${r.open.length} open, ${r.unhandled} unhandled` : "Incidents: none open")
  for (const i of r.open) lines.push(`  ${incidentLine(i)}`)
  const n = opts.closed ?? 0
  if (n > 0 && r.closed.length) {
    lines.push("Closed:")
    for (const i of r.closed.slice(0, n)) lines.push(`  ${when(i.closedAt ?? i.lastAt)} ${i.name} (${i.closedBy}): ${i.closeText ?? ""}`)
  }
  return lines.join("\n")
}
