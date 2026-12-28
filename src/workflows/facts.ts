import type { Fact, JobEventRow } from "@/jobs/outbox"
import type { SignalEmission } from "./signals"
import type { WorkActivity } from "./wake"
import { stripSecrets } from "./strip-secrets"
import type { ForgeComment } from "@/channels/github"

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

/** A comment or review on GitHub (#3881): `issue.commented`,
 *  `pr.commented` or `pr.reviewed`. The summary says who and, for a
 *  review, its verdict, never the text. `agentId` is the author when it is
 *  known, "unknown" from an account AgentX posts with too
 *  (events/own-comment.ts), and absent for any other account. */
export function commentFact(c: ForgeComment): Fact {
  return {
    family: "work",
    type: c.type,
    ref: c.ref,
    ...(c.agentId ? { agentId: c.agentId } : {}),
    data: {
      summary: `${c.type} ${c.ref} by ${c.login}${c.state ? `: ${c.state}` : ""}`,
      writtenAt: c.writtenAt,
      ...(c.byAgentx ? { byAgentx: true } : {}),
    },
  }
}

/** A pull or merge request that was merged (#3881): `pr.merged`, ref
 *  `owner/repo#12` on GitHub, `group/project!3` on GitLab. Null for one
 *  that is not merged. */
export function mergedFact(event: { action: string; repo: string; number: number; merged?: boolean }, source: "github" | "gitlab"): Fact | null {
  if (event.action !== "closed" || !event.merged) return null
  const ref = `${event.repo}${source === "gitlab" ? "!" : "#"}${event.number}`.toLowerCase()
  return { family: "work", type: "pr.merged", ref, data: { summary: `pr.merged ${ref}` } }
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
