import { normalizeHome } from "@/a2a/home"
import type { RequestRecord } from "@/requests/store"
import { projectOf } from "@/requests/project"
import { attachAndLog } from "./brief"
import { prCard, requestCard, ruleCards } from "./cards"
import { citedRules, isFailingVerdict } from "./export"
import { openIssueOf, type PrecedentGitHub } from "./github"
import type { PrecedentStore } from "./store"

// --- The daemon side of the precedent cards (#2619) ---
//
// Writes a card on each PR merge and request close, sweeps for the ones it
// missed while it was down (C2: on start and once a day, from the newest
// card, the first sweep being the 30-day seed), keeps the open issues for
// linking, and builds the block a new brief is given.

export interface PrecedentSettings { enabled: boolean; repos: string[]; seedDays: number; briefs: boolean }

export interface PrecedentDeps {
  store: PrecedentStore
  github: PrecedentGitHub | null
  /** Closed requests since a time, newest first. */
  closedRequests: ((since: number, limit: number) => RequestRecord[]) | null
  settings: () => PrecedentSettings
  log: (msg: string) => void
  now?: () => number
}

/** A sweep reads a little before the newest card: a card written by the
 *  live hook just before a missed one must not hide it. */
const OVERLAP_MS = 3_600_000
const SWEEP_REQUESTS_MAX = 2000
/** Runs a brief is never given cards on: schedules wake their owner with
 *  a job, they are not new work. */
const NOT_BRIEFS = new Set(["cron"])

export interface BriefInput {
  channel: string
  chatId: string
  text: string
  /** The issue or merge request a hand-off is about, when its sender named one. */
  home?: unknown
}

/** The project the work belongs to. A named home decides before any word of
 *  the message: a hand-off about one project often mentions another (#3727).
 *  A home that is a link we cannot read is unclear: null, never a guess. */
function projectOfBrief(input: BriefInput): string | null {
  const home = normalizeHome(input.home)
  const named = home && /^([^:]+\/[^:]+)[#!]\d+$/.exec(home)
  if (named) return named[1]
  return home?.includes("://") ? null : projectOf(input)
}

export class PrecedentService {
  private sweeping = false
  private readonly now: () => number

  constructor(private deps: PrecedentDeps) { this.now = deps.now ?? Date.now }

  private on(repo?: string): boolean {
    const s = this.deps.settings()
    return s.enabled && (!repo || s.repos.includes(repo))
  }

  async onPullRequest(ev: { action: string; repo: string; number: number; merged?: boolean }): Promise<void> {
    if (ev.action !== "closed" || !ev.merged || !this.deps.github || !this.on(ev.repo)) return
    try {
      const pr = await this.deps.github.mergedPr(ev.repo, ev.number)
      if (pr && this.deps.store.add(prCard(pr))) this.deps.log(`[precedents] card for ${ev.repo}#${ev.number}`)
    } catch (e: any) {
      this.deps.log(`[precedents] ${ev.repo}#${ev.number} not read (${e?.message ?? e}); the next sweep writes it`)
    }
  }

  onRequestClosed(r: RequestRecord): void {
    if (!this.on()) return
    const card = requestCard(r)
    try {
      if (card && this.deps.store.add(card)) this.deps.log(`[precedents] card for request ${r.id}`)
    } catch (e: any) {
      this.deps.log(`[precedents] request ${r.id} card failed (${e?.message ?? e})`)
    }
  }

  onIssue(ev: { action: string; repo: string; number: number; title?: string; body?: string | null; url?: string }): void {
    if (!this.on(ev.repo)) return
    if (ev.action === "closed" || ev.action === "deleted" || ev.action === "transferred") this.deps.store.closeIssue(ev.repo, ev.number)
    else if (["opened", "reopened", "edited"].includes(ev.action)) {
      this.deps.store.setOpenIssue(openIssueOf(ev.repo, { number: ev.number, title: ev.title, body: ev.body, html_url: ev.url }))
    }
  }

  /** A review or comment: counted when it fails a change on a founding rule. */
  onReviewText(ev: { key: string; repo: string; number: number; text: string; state?: string }): void {
    if (!this.on(ev.repo) || !isFailingVerdict(ev.text, ev.state)) return
    const rules = citedRules(ev.text)
    if (rules.length) this.deps.store.addRuleCite(ev.key, ev.repo, ev.number, rules, this.now())
  }

  /** Writes every card missing since the newest one; on an empty store,
   *  the last `seedDays` and the founding rules. */
  async sweep(): Promise<{ prs: number; requests: number; rules: number; issues: number }> {
    const done = { prs: 0, requests: 0, rules: 0, issues: 0 }
    const s = this.deps.settings()
    if (!s.enabled || this.sweeping) return done
    this.sweeping = true
    const { store, github } = this.deps
    const now = this.now()
    const seedFrom = now - s.seedDays * 86_400_000
    try {
      if (this.deps.closedRequests) {
        const newest = store.newest("request")
        for (const r of this.deps.closedRequests(newest ? newest - OVERLAP_MS : seedFrom, SWEEP_REQUESTS_MAX)) {
          const card = requestCard(r)
          if (card && store.add(card)) done.requests++
        }
      }
      for (const repo of github ? s.repos : []) {
        try {
          const newest = store.newestFor("pr", repo)
          for (const pr of await github!.mergedSince(repo, newest ? newest - OVERLAP_MS : seedFrom)) {
            if (!store.has("pr", `${repo}#${pr.number}`) && store.add(prCard(pr))) done.prs++
          }
          const md = await github!.file(repo, "CLAUDE.md")
          if (md) for (const card of ruleCards(md.text, repo, md.url, now)) if (store.add(card)) done.rules++
          const issues = await github!.openIssues(repo)
          store.replaceOpenIssues(repo, issues)
          done.issues += issues.length
        } catch (e: any) {
          this.deps.log(`[precedents] sweep of ${repo} stopped (${e?.message ?? e}); the next sweep goes on from the newest card`)
        }
      }
      if (done.prs || done.requests || done.rules) this.deps.log(`[precedents] sweep wrote ${done.prs} PR, ${done.requests} request and ${done.rules} rule card(s)`)
    } finally {
      this.sweeping = false
    }
    return done
  }

  /** The block for a fresh run's brief, or undefined. */
  brief(input: BriefInput): string | undefined {
    const s = this.deps.settings()
    if (!s.enabled || !s.briefs || NOT_BRIEFS.has(input.channel) || !input.text.trim()) return undefined
    try {
      // Only briefs of a listed repository get cards: a client chat or an
      // unlisted project gets no block (#2789 review B1).
      // A home is lower-cased, so the listed spelling is the one used.
      const named = projectOfBrief(input)?.toLowerCase()
      const project = s.repos.find((r) => r.toLowerCase() === named)
      if (!project) return undefined
      const issue = /^([^:]+\/[^:]+):issue:(\d+)$/.exec(input.chatId)
      const self = issue ? `${issue[1]}#${issue[2]}` : null
      return attachAndLog(this.deps.store, { ref: `${input.channel}:${input.chatId}`, text: input.text, project, self }, this.now()) || undefined
    } catch (e: any) {
      this.deps.log(`[precedents] brief block skipped (${e?.message ?? e})`)
      return undefined
    }
  }
}
