import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import type { z } from "zod"
import type { mergeReadyConfigSchema } from "@/daemon/config"
import type { MergePolicyGitHub, PolicyPullRequest } from "./merge-policy"

// --- Merge-ready cue (#2467 item 9) ---
//
// Cue, don't call. When a pull request is Ready (open, not a draft) and its
// review passed on its current head commit, the daemon publishes ONE named
// event, `pr.merge_ready`, for that head. The agent that merges subscribes
// to it with `delivery: "wake"`; anyone who wants a copy subscribes with
// `digest` or `notice`. Nobody has to relay "it passed, please merge".
//
// A review passes in one of two ways, both tied to the head commit:
//   - a comment by a reviewer agent (`reviewers`, matched by the
//     `<!-- agentx:<id> -->` mark AgentX puts on every agent comment) whose
//     opening lines say PASS and name the head commit (7+ hex characters);
//   - an "Approve" review on GitHub from a login that is not an AgentX
//     account and not the PR's author.
// A PASS on an older head counts for nothing: a later push needs a new one.
// A PASS given while the PR is a draft is kept and fires when it is marked
// Ready on the same head.
//
// When the PR is merged, the time from the review pass to the merge is
// written next to the cue, in `.agentx/quality/merge-ready.jsonl`, so the
// before/after the item asks for can be measured.
//
// A head that `held` names a reason for (a Codex trial PR whose
// `agentx/codex-gate` is not green, #2891) gets no cue: the pass is kept and
// `release` sends the cue once the hold is gone on the same head.

export type MergeReadyConfig = z.infer<typeof mergeReadyConfigSchema>

export const MERGE_READY_EVENT = "pr.merge_ready"

/** Opening lines of a comment read for the verdict. */
const VERDICT_LINES = 3
const SHA_PATTERN = /\b[0-9a-f]{7,40}\b/gi
/** A PASS next to one of these is not a pass. */
const NEGATIVE = /\b(NOT\s+READY|NOT\s+PASS|NO\s+PASS|FAIL(ED)?|BLOCK(ED)?|CHANGES\s+(NEEDED|REQUESTED))\b/i

export interface MergeReadyRecord {
  kind: "ready" | "merged"
  at: string
  repo: string
  pr: number
  sha: string
  /** Who passed the review: an agent id or a GitHub login. */
  by: string
  /** When the review passed (the comment or approval was seen). */
  passAt: string
  /** merged: minutes from the review pass to the merge. */
  passToMergeMinutes?: number
}

export interface MergeReadyJournal {
  append(record: MergeReadyRecord): void
  load(): MergeReadyRecord[]
}

export function mergeReadyJournalPath(cwd = process.cwd()): string {
  return `${cwd}/.agentx/quality/merge-ready.jsonl`
}

export class FileMergeReadyJournal implements MergeReadyJournal {
  constructor(private path: string, private log: (msg: string) => void = () => {}) {}

  append(record: MergeReadyRecord): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      appendFileSync(this.path, JSON.stringify(record) + "\n")
    } catch (e: any) {
      this.log(`journal write failed: ${e?.message || e}`)
    }
  }

  load(): MergeReadyRecord[] {
    if (!existsSync(this.path)) return []
    const out: MergeReadyRecord[] = []
    for (const line of readFileSync(this.path, "utf8").split("\n").slice(-5000)) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line)) } catch { /* a torn last line is skipped */ }
    }
    return out
  }
}

/** The agent id in a comment's `<!-- agentx:<id> -->` mark, if any. */
export function commentAgent(body: string): string | undefined {
  return body.match(/<!--\s*agentx:([a-z0-9][\w-]*)\s*-->/i)?.[1]
}

/** Does the comment's opening say PASS, and which commits does it name?
 *  PASS must be in capitals, as reviewers write their verdict. */
export function readVerdict(body: string): { pass: boolean; shas: string[] } {
  const opening = body.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, VERDICT_LINES).join("\n")
  const pass = /\bPASS\b/.test(opening) && !NEGATIVE.test(opening)
  return { pass, shas: (opening.match(SHA_PATTERN) ?? []).map((s) => s.toLowerCase()) }
}

export interface PublishedCue {
  name: string
  summary: string
  ref?: string
}

export interface MergeReadyDeps {
  config: () => MergeReadyConfig
  github: Pick<MergePolicyGitHub, "getPullRequest" | "getReviews">
  isAgentLogin: (login: string) => boolean
  publish: (cue: PublishedCue) => void
  journal: MergeReadyJournal
  /** Why this head may not merge yet; undefined when nothing holds it. */
  held?: (repo: string, number: number, sha: string) => string | undefined
  now?: () => number
  log?: (msg: string) => void
}

interface Pass { sha: string; by: string; at: number }

export class MergeReadyCue {
  /** Latest pass per PR (`repo#n`). */
  private passes = new Map<string, Pass>()
  /** Cues sent and not merged yet, per PR. */
  private sent = new Map<string, Pass>()
  private readonly now: () => number
  private readonly log: (msg: string) => void

  constructor(private deps: MergeReadyDeps) {
    this.now = deps.now ?? Date.now
    this.log = deps.log ?? (() => {})
    for (const r of deps.journal.load()) {
      const key = `${r.repo}#${r.pr}`
      if (r.kind === "ready") this.sent.set(key, { sha: r.sha, by: r.by, at: Date.parse(r.passAt) })
      else this.sent.delete(key)
    }
  }

  /** A comment on an issue or PR. Only a reviewer's PASS counts. */
  async onComment(e: { action: string; repo: string; number: number; body: string; login: string; isPullRequest?: boolean }): Promise<boolean> {
    const cfg = this.deps.config()
    if (!cfg.enabled || e.isPullRequest === false) return false
    if (e.action !== "created" && e.action !== "edited") return false
    const by = commentAgent(e.body)
    if (!by || !cfg.reviewers.includes(by)) return false
    const { pass, shas } = readVerdict(e.body)
    if (!pass) return false
    // The mark is plain text: on a public repo anyone can type it. Only a
    // comment posted by an AgentX account counts.
    if (!e.login || !this.deps.isAgentLogin(e.login)) {
      this.log(`${e.repo}#${e.number}: PASS mark from non-agent login ${e.login || "(none)"}; no cue`)
      return false
    }
    const pr = await this.deps.github.getPullRequest(e.repo, e.number)
    const head = (pr.headSha ?? "").toLowerCase()
    if (!shas.some((s) => head.startsWith(s))) {
      this.log(`${e.repo}#${e.number}: ${by} PASS does not name head ${head.slice(0, 8)}; no cue`)
      return false
    }
    return this.passed(e.repo, pr, by)
  }

  /** A GitHub review. An approval of the head by a person counts. */
  async onReview(e: { action: string; repo: string; number: number; state: string; login: string }): Promise<boolean> {
    if (!this.deps.config().enabled) return false
    if (e.action !== "submitted" || e.state !== "approved" || this.deps.isAgentLogin(e.login)) return false
    const pr = await this.deps.github.getPullRequest(e.repo, e.number)
    const author = pr.authorLogin.toLowerCase()
    const reviews = await this.deps.github.getReviews(e.repo, e.number)
    const ok = reviews.some((r) => r.state === "approved" && r.commitId === pr.headSha
      && r.login.toLowerCase() === e.login.toLowerCase() && r.login.toLowerCase() !== author)
    return ok ? this.passed(e.repo, pr, e.login) : false
  }

  /** A pull_request event: Ready after a pass fires; a merge is measured. */
  async onPullRequest(e: { action: string; repo: string; number: number; headSha: string; draft?: boolean; merged?: boolean }): Promise<boolean> {
    if (!this.deps.config().enabled) return false
    const key = `${e.repo}#${e.number}`
    if (e.action === "ready_for_review") {
      const p = this.passes.get(key)
      if (!p || p.sha !== e.headSha) return false
      return this.passed(e.repo, await this.deps.github.getPullRequest(e.repo, e.number), p.by, p.at)
    }
    if (e.action !== "closed") return false
    this.passes.delete(key)
    const cue = this.sent.get(key)
    this.sent.delete(key)
    if (!e.merged || !cue) return false
    const minutes = Math.round((this.now() - cue.at) / 60_000)
    this.deps.journal.append({
      kind: "merged", at: new Date(this.now()).toISOString(), repo: e.repo, pr: e.number,
      sha: e.headSha, by: cue.by, passAt: new Date(cue.at).toISOString(), passToMergeMinutes: minutes,
    })
    this.log(`${key}: merged ${minutes} min after the review passed`)
    return true
  }

  /** The hold on a PR may be gone (its Codex gate turned green): send the
   *  cue for a pass kept on the current head. */
  async release(repo: string, number: number): Promise<boolean> {
    if (!this.deps.config().enabled) return false
    const p = this.passes.get(`${repo}#${number}`)
    if (!p) return false
    const pr = await this.deps.github.getPullRequest(repo, number)
    return pr.headSha === p.sha ? this.passed(repo, pr, p.by, p.at) : false
  }

  /** Record the pass; send the cue when the PR is Ready and this head has
   *  none yet. */
  private passed(repo: string, pr: PolicyPullRequest, by: string, at = this.now()): boolean {
    const key = `${repo}#${pr.number}`
    this.passes.set(key, { sha: pr.headSha, by, at })
    if (pr.state !== "open" || pr.draft) return false
    if (this.sent.get(key)?.sha === pr.headSha) return false
    const hold = this.deps.held?.(repo, pr.number, pr.headSha)
    if (hold) {
      this.log(`${key}@${pr.headSha.slice(0, 7)}: pass by ${by} kept, no cue: ${hold}`)
      return false
    }
    const pass = { sha: pr.headSha, by, at }
    this.sent.set(key, pass)
    this.deps.publish({
      name: MERGE_READY_EVENT,
      summary: `${key} is ready to merge: Ready, review passed by ${by} on head ${pr.headSha.slice(0, 8)}. Merge that head when CI and agentx/merge-policy are green; a core change also needs a person's approval.`,
      ...(pr.url ? { ref: pr.url } : {}),
    })
    this.deps.journal.append({
      kind: "ready", at: new Date(this.now()).toISOString(), repo, pr: pr.number,
      sha: pr.headSha, by, passAt: new Date(at).toISOString(),
    })
    this.log(`${key}@${pr.headSha.slice(0, 7)}: ${MERGE_READY_EVENT} sent (pass by ${by})`)
    return true
  }
}
