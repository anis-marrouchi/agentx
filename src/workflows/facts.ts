import type { Fact } from "@/jobs/outbox"
import type { SignalEmission } from "./signals"
import type { WorkActivity } from "./wake"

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
 *  ref (`*` for a global one). */
export function signalFact(s: SignalEmission): Fact {
  return {
    family: "signal",
    type: `signal.${s.name}`,
    ref: s.scope === "workflow" && s.workflowId ? s.workflowId : "*",
    data: { name: s.name, scope: s.scope, workflowId: s.workflowId, payload: s.payload },
  }
}
