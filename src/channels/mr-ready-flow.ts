import { MR_FLOW_WORKFLOW } from "@/actions/builtin/mr-flow"
import type { MergeRequestEventInfo, MergeRequestNote } from "./gitlab"

// --- From Ready to live: one owner at each step (#3122 AC3) ---
//
// The steps are the `mr-ready-flow` workflow (workflows/templates/
// mr-ready-flow.yaml), one run per MR (entity <repo>!<number>), so they
// show on the Workflows page with their runs:
//   review     hand the MR to the reviewer, open the reviewer's item
//   wait_pass  wait for the reviewer's PASS (or a close, or the deployer's live)
//   deploy     hand it to the deployer to merge and deploy
//   wait_live  wait for a note that says it is live with a commit sha
//   close      close the reviewer's item with that note as its proof
//
// No parent fits: the cx-ship-* steps are children of cx-request-lifecycle,
// one run per approved client request (a CX request id and a client-map
// `ship.on`), and the MRs this covers (AgentX, Mirage, ...) have none.
//
// This file only reads GitLab events for that workflow: an MR that turns
// Ready starts a run (one per MR; the run store keeps it across restarts),
// and a note or a close is one `mr-flow` signal to the run of that MR.

export { MR_FLOW_WORKFLOW }
export const MR_FLOW_SIGNAL = "mr-flow"

export interface MrReadyFlowConfig {
  /** Agent id handed every MR that becomes ready. Unset: the flow is off. */
  reviewer?: string
  /** Agent id handed every MR the reviewer passed. Unset: no deploy step. */
  deployer?: string
  /** Only these projects (group/project). Empty: every project. */
  projects?: string[]
}

/** What the run of an MR is told, as the `mr-flow` signal's payload.
 *  `kind`: pass (the reviewer's PASS), live (a live note with a sha),
 *  live-deployer (the same, from the deployer), closed (closed unmerged). */
export interface MrFlowSignal {
  mr: string
  kind: "pass" | "live" | "live-deployer" | "closed"
  by?: string
  sha?: string
  proof: string
}

export interface MrReadyBridgeDeps {
  config: () => MrReadyFlowConfig | undefined
  /** Is a run of the workflow open for this MR (<repo>!<number>)? */
  hasRun(mr: string): boolean
  /** Start the workflow's run for this MR. */
  start(inputs: { mr: string; repo: string; number: number; url: string; title: string }): Promise<void> | void
  /** Send the signal to the run waiting on this MR. */
  signal(payload: MrFlowSignal): void
  log(msg: string): void
}

/** A reviewer's PASS verdict: the word PASS in capitals, and no FAIL,
 *  BLOCK or CHANGES NEEDED (our verdict words for "not yet"). */
export function isPassNote(text: string): boolean {
  return /\bPASS\b/.test(text) && !/\b(FAIL|FAILED|BLOCK|BLOCKED|NOT PASS|CHANGES NEEDED)\b/.test(text)
}

/** "Not live", "isn't live", "is not live yet", "not deployed": a note
 *  that names a sha but says it is not live (yet). */
const NOT_LIVE = /\b(not|isn['’]?t|aren['’]?t|never)\s+(yet\s+)?(live|deployed)\b|\bnot\s+yet\s+live\b/i

/** A note that says the MR is live, with the commit sha that is. Null
 *  for a note that says it is not live, or not deployed. */
export function liveShaOf(text: string): string | null {
  if (!/\blive\b/i.test(text) || NOT_LIVE.test(text)) return null
  const m = text.match(/\b[0-9a-f]{7,40}\b/)
  return m && /[a-f]/.test(m[0]) && /\d/.test(m[0]) ? m[0] : null
}

export class MrReadyBridge {
  constructor(private readonly deps: MrReadyBridgeDeps) {}

  private cfg(repo: string): MrReadyFlowConfig | null {
    const c = this.deps.config()
    if (!c?.reviewer) return null
    if (c.projects?.length && !c.projects.some((p) => p.toLowerCase() === repo.toLowerCase())) return null
    return c
  }

  onMergeRequest(ev: MergeRequestEventInfo): void {
    const mr = `${ev.repo}!${ev.number}`
    if (!this.cfg(ev.repo)) return
    if (ev.action === "closed" && !ev.merged) {
      if (this.deps.hasRun(mr)) this.deps.signal({ mr, kind: "closed", proof: `closed without a merge${ev.url ? `: ${ev.url}` : ""}` })
      return
    }
    if (!ev.readyNow || this.deps.hasRun(mr)) return
    Promise.resolve(this.deps.start({ mr, repo: ev.repo, number: ev.number, url: ev.url ?? mr, title: ev.title ?? "" }))
      .then(() => this.deps.log(`[mr-flow] ${mr}: ${MR_FLOW_WORKFLOW} run started`))
      .catch((e: any) => this.deps.log(`[mr-flow] ${mr}: could not start ${MR_FLOW_WORKFLOW}: ${e?.message ?? e}`))
  }

  onNote(n: MergeRequestNote): void {
    const mr = `${n.repo}!${n.number}`
    const c = this.cfg(n.repo)
    if (!c || !n.agentId || !this.deps.hasRun(mr)) return
    const proof = n.url ?? `note on ${mr}`
    if (n.agentId === c.reviewer && isPassNote(n.text)) {
      this.deps.signal({ mr, kind: "pass", by: n.agentId, proof })
      return
    }
    const sha = liveShaOf(n.text)
    if (!sha) return
    this.deps.signal({ mr, kind: n.agentId === c.deployer ? "live-deployer" : "live", by: n.agentId, sha, proof })
  }
}
