import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { dirname } from "path"
import type { MergeRequestEventInfo, MergeRequestNote } from "./gitlab"

// --- From Ready to live: one owner at each step (#3122 AC3) ---
//
// An MR marked Ready used to wait for someone to notice it, and a PASS
// waited for someone to merge it. Per MR (key <repo>!<number>):
//   - it leaves draft (or opens ready): a hand-off goes to the reviewer
//     agent, and an open item is made for the reviewer that stays open
//     until the MR is live;
//   - the reviewer posts a PASS note on it: a hand-off goes to the
//     deployer agent to merge and deploy;
//   - a note says it is live with a commit sha: the open item closes with
//     that note as its proof, and the MR leaves the flow;
//   - closed without a merge: the open item closes, the MR leaves.
// Each step goes once per MR (a second Ready or PASS sends nothing). The
// MRs in the flow persist, so a restart neither forgets one nor sends a
// hand-off twice. Off while no reviewer is configured.

export interface MrReadyFlowConfig {
  /** Agent id handed every MR that becomes ready. Unset: the flow is off. */
  reviewer?: string
  /** Agent id handed every MR the reviewer passed. Unset: no deploy step. */
  deployer?: string
  /** Only these projects (group/project). Empty: every project. */
  projects?: string[]
}

export interface MrFlowEntry {
  repo: string
  number: number
  url?: string
  title?: string
  stage: "review" | "deploy"
  readyAt: string
  passAt?: string
  /** The reviewer's open item (a request id), closed at live. */
  itemId?: string
}

export interface MrReadyFlowDeps {
  config: () => MrReadyFlowConfig | undefined
  /** Where the flow persists. Unset: memory only. */
  file?: string
  /** Start a hand-off to `agentId` about `home` (the MR's URL or ref). */
  handOff(agentId: string, message: string, home: string): void
  /** Make the reviewer's open item; returns its id. */
  openItem?(agentId: string, text: string, home: string): string | undefined
  /** Close an open item with its proof. */
  closeItem?(id: string, evidence: string): void
  log(msg: string): void
  now?: () => number
}

/** A reviewer's PASS verdict: the word PASS in capitals, no FAIL or BLOCK. */
export function isPassNote(text: string): boolean {
  return /\bPASS\b/.test(text) && !/\b(FAIL|FAILED|BLOCK|BLOCKED|NOT PASS)\b/.test(text)
}

/** A note that says the MR is live, with the commit sha that is. */
export function liveShaOf(text: string): string | null {
  if (!/\blive\b/i.test(text)) return null
  const m = text.match(/\b[0-9a-f]{7,40}\b/)
  return m && /[a-f]/.test(m[0]) && /\d/.test(m[0]) ? m[0] : null
}

export class MrReadyFlow {
  private entries: Record<string, MrFlowEntry> = {}

  constructor(private readonly deps: MrReadyFlowDeps) {
    if (deps.file && existsSync(deps.file)) {
      try {
        const raw = JSON.parse(readFileSync(deps.file, "utf-8")) as { entries?: Record<string, MrFlowEntry> }
        if (raw?.entries && typeof raw.entries === "object") this.entries = raw.entries
      } catch (e: any) {
        deps.log(`[mr-flow] could not read ${deps.file}: ${e?.message ?? e}; starting empty`)
      }
    }
  }

  /** The MRs in the flow, oldest first. */
  open(): MrFlowEntry[] {
    return Object.values(this.entries).sort((a, b) => a.readyAt.localeCompare(b.readyAt))
  }

  private cfg(repo: string): MrReadyFlowConfig | null {
    const c = this.deps.config()
    if (!c?.reviewer) return null
    if (c.projects?.length && !c.projects.some((p) => p.toLowerCase() === repo.toLowerCase())) return null
    return c
  }

  onMergeRequest(ev: MergeRequestEventInfo): void {
    const key = `${ev.repo}!${ev.number}`
    const had = this.entries[key]
    if (ev.action === "closed" && !ev.merged) {
      if (!had) return
      this.end(key, had, `closed without a merge${ev.url ? `: ${ev.url}` : ""}`)
      return
    }
    if (!ev.readyNow || had) return
    const c = this.cfg(ev.repo)
    if (!c?.reviewer) return
    const home = ev.url ?? key
    const now = new Date(this.now()).toISOString()
    const entry: MrFlowEntry = { repo: ev.repo, number: ev.number, stage: "review", readyAt: now, ...(ev.url ? { url: ev.url } : {}), ...(ev.title ? { title: ev.title } : {}) }
    try {
      entry.itemId = this.deps.openItem?.(c.reviewer, `Review MR ${key}${ev.title ? ` "${ev.title}"` : ""} and see it through to live (open until a live sha is posted on it)`, home)
    } catch (e: any) {
      this.deps.log(`[mr-flow] ${key}: could not open the reviewer's item: ${e?.message ?? e}`)
    }
    this.entries[key] = entry
    this.save()
    this.send(c.reviewer, key, home,
      `MR ${home}${ev.title ? ` ("${ev.title}")` : ""} was marked Ready for review. Review it against its issue's acceptance criteria. ` +
      `Post your verdict as a note on the MR: the word PASS when it passes (a PASS hands it to ${c.deployer ?? "nobody yet: no deployer is configured"} to merge and deploy), or what must change. ` +
      `It stays on your open list until a note on it says it is live with the commit sha.`)
  }

  onNote(n: MergeRequestNote): void {
    const key = `${n.repo}!${n.number}`
    const entry = this.entries[key]
    if (!entry || !n.agentId) return
    const c = this.cfg(n.repo)
    // Live counts after the PASS, or from the deployer: a review note that
    // names a sha and the word "live" is not a deploy.
    const live = liveShaOf(n.text)
    if (live && !isPassNote(n.text) && (entry.stage === "deploy" || n.agentId === c?.deployer)) {
      this.end(key, entry, n.url ?? `live sha ${live} on ${key}`)
      return
    }
    if (entry.stage !== "review" || !c || n.agentId !== c.reviewer || !isPassNote(n.text)) return
    entry.stage = "deploy"
    entry.passAt = new Date(this.now()).toISOString()
    this.save()
    if (!c.deployer) {
      this.deps.log(`[mr-flow] ${key}: PASS from ${n.agentId}; no deployer configured, nobody handed the merge`)
      return
    }
    const home = entry.url ?? key
    this.send(c.deployer, key, home,
      `MR ${home}${entry.title ? ` ("${entry.title}")` : ""} got a PASS from ${n.agentId}${n.url ? ` (${n.url})` : ""}. Merge it and deploy it. ` +
      `When it is live, post a note on the MR that says "live" with the commit sha that is live: that closes it on ${c.reviewer}'s list.`)
  }

  private send(agentId: string, key: string, home: string, message: string): void {
    try {
      this.deps.handOff(agentId, message, home)
      this.deps.log(`[mr-flow] ${key}: handed to ${agentId}`)
    } catch (e: any) {
      this.deps.log(`[mr-flow] ${key}: hand-off to ${agentId} failed: ${e?.message ?? e}`)
    }
  }

  private end(key: string, entry: MrFlowEntry, evidence: string): void {
    delete this.entries[key]
    this.save()
    if (entry.itemId) {
      try { this.deps.closeItem?.(entry.itemId, evidence) } catch (e: any) {
        this.deps.log(`[mr-flow] ${key}: could not close item ${entry.itemId}: ${e?.message ?? e}`)
      }
    }
    this.deps.log(`[mr-flow] ${key}: left the flow (${evidence})`)
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private save(): void {
    if (!this.deps.file) return
    try {
      mkdirSync(dirname(this.deps.file), { recursive: true })
      writeFileSync(this.deps.file, JSON.stringify({ entries: this.entries }, null, 2))
    } catch (e: any) {
      this.deps.log(`[mr-flow] could not write ${this.deps.file}: ${e?.message ?? e}`)
    }
  }
}
