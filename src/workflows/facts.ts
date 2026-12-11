import type { Fact, JobEventRow } from "@/jobs/outbox"
import type { SignalEmission } from "./signals"
import type { WorkActivity } from "./wake"
import { stripSecrets } from "./strip-secrets"

// --- Workflow happenings as event log facts (#3194 B1) ---

/** A note or label change: `issue.commented`, `issue.labeled`, and `mr.*`
 *  for a merge request ref (`group/project!3`). */
export function workFact(a: WorkActivity): Fact {
  return {
    family: "work",
    type: `${a.ref.includes("!") ? "mr" : "issue"}.${a.on === "note" ? "commented" : "labeled"}`,
    ref: a.ref,
    data: { selfMarked: a.selfMarked, ...(a.labels ? { labels: a.labels } : {}), ...(a.byAgentx ? { byAgentx: true } : {}) },
  }
}

/** A workflow signal: `signal.<name>`, with the emitting workflow as its
 *  ref (`*` for a global one). The payload is kept 30 days and put on the
 *  bus, so fields named like a credential are left out (#3306 review);
 *  the paused runs are resumed from the emission itself, unchanged. */
export function signalFact(s: SignalEmission): Fact {
  return {
    family: "signal",
    type: `signal.${s.name}`,
    ref: s.scope === "workflow" && s.workflowId ? s.workflowId : "*",
    data: { name: s.name, scope: s.scope, workflowId: s.workflowId, payload: stripSecrets(s.payload) },
  }
}

/** A logged `signal.<name>` row as the signal it was, for a wait that
 *  missed it. The payload is the logged one, without credential fields. */
export function loggedSignal(row: JobEventRow): SignalEmission {
  const d = (row.data ?? {}) as Partial<SignalEmission>
  return {
    name: String(d.name ?? ""),
    scope: d.scope === "workflow" ? "workflow" : "global",
    workflowId: String(d.workflowId ?? ""),
    payload: d.payload ?? {},
    emittedAt: new Date(row.at).toISOString(),
  }
}
