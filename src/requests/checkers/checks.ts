import { REVIEW_STATUS_CONTEXT } from "@/quality/review-gate"
import { MERGE_POLICY_CONTEXT } from "@/quality/merge-policy"
import type { CheckContext, CheckResult, ChecksSpec } from "./index"
import { forgeGet, forgeHeaders, parseRef, type ForgeConnectors } from "./issue"

// --- checks: every check of a pull request's commit has finished (#3873) ---
//
// Met when the commit has at least one check and none still runs; green or
// red is in the evidence. Only the commit named is read, so the checks of a
// newer push never count for it. GitHub only: a GitLab merge request has no
// reader here yet.

export interface CommitChecks {
  /** Each finished check, with how it ended. */
  finished: Array<{ name: string; conclusion: string }>
  /** The names of those still queued or running. */
  running: string[]
  /** When the last one finished (epoch ms); null when unknown. */
  finishedAt: number | null
  /** The pull request's head commit now, and its web address. */
  head: string
  url: string
}

/** Reads the checks of one commit of a pull request, or says why not. */
export type ChecksReader = (project: string, number: number, commit: string) => Promise<CommitChecks | { error: string }>

const PASSED = new Set(["success", "neutral", "skipped"])
const PER_PAGE = 100
/** A commit with more checks than this is not read to the end. */
const PAGES_MAX = 10
const NAMES_MAX = 8

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

export function parseChecksSpec(raw: Record<string, unknown>): ChecksSpec | string {
  const provider = str(raw.provider).toLowerCase() || "github"
  if (provider !== "github") return "the checks check reads GitHub pull requests only"
  const ref = str(raw.ref)
  if (!ref || ref.length > 500 || !parseRef("github", ref) || /\/issues\/\d+\/*$/.test(ref)) return 'ref must be "owner/repo#12" or the pull request address'
  const commit = str(raw.commit).toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(commit)) return "commit must be the full 40-character hash of the commit you pushed (git rev-parse HEAD)"
  return { kind: "checks", provider: "github", ref, commit }
}

const names = (list: string[]) =>
  list.slice(0, NAMES_MAX).join(", ") + (list.length > NAMES_MAX ? ` and ${list.length - NAMES_MAX} more` : "")

export async function checkChecks(spec: ChecksSpec, ctx: CheckContext): Promise<CheckResult> {
  if (!ctx.checks) return { verdict: "unverifiable", detail: "no github connector on this node" }
  const ref = parseRef("github", spec.ref)
  if (!ref) return { verdict: "unverifiable", detail: `${spec.ref} is not a pull request reference` }
  const seen = await ctx.checks(ref.project, ref.number, spec.commit)
  if ("error" in seen) return { verdict: "unverifiable", detail: seen.error }
  const at = `${seen.url} at ${spec.commit.slice(0, 12)}`
  const moved = seen.head && seen.head !== spec.commit ? ` The pull request has a newer commit, ${seen.head.slice(0, 12)}; this check is not about it.` : ""
  if (seen.running.length) {
    return { verdict: "not_met", detail: `${seen.running.length} of ${seen.running.length + seen.finished.length} checks still run on ${at}: ${names(seen.running)}.${moved}` }
  }
  if (!seen.finished.length) return { verdict: "not_met", detail: `no check has started on ${at}.${moved}` }
  const failed = seen.finished.filter((c) => !PASSED.has(c.conclusion))
  const total = seen.finished.length
  const detail = failed.length
    ? `Checks finished red on ${at}: ${failed.length} of ${total} did not pass (${names(failed.map((c) => `${c.name}: ${c.conclusion}`))}).${moved}`
    : `Checks finished green on ${at}: all ${total} passed.${moved}`
  return { verdict: "met", detail, ci: { red: failed.length > 0, finishedAt: seen.finishedAt } }
}

/** The reader over the GitHub connector. Check suites are read beside the
 *  check runs: a workflow whose next job has not been created yet shows no
 *  running check, only a suite that is not completed. */
export function forgeChecksReader(connectors: ForgeConnectors, doFetch: typeof fetch = fetch): ChecksReader {
  return async (project, number, commit) => {
    const c = connectors.github
    if (!c) return { error: "no github connector on this node (channels.github or requests.checkers.github)" }
    const base = `${c.apiUrl.replace(/\/$/, "")}/repos/${project}`
    const headers = forgeHeaders("github", connectors)
    const list = async (path: string, field: string): Promise<any[] | { error: string }> => {
      const out: any[] = []
      for (let page = 1; page <= PAGES_MAX; page++) {
        const res = await forgeGet(doFetch, `${base}/commits/${commit}/${path}?per_page=${PER_PAGE}&page=${page}`, headers)
        if (!res.ok) return { error: res.error }
        const items = Array.isArray(res.body?.[field]) ? res.body[field] : []
        out.push(...items)
        if (items.length < PER_PAGE) return out
      }
      return { error: `${project}@${commit.slice(0, 12)} has more than ${PAGES_MAX * PER_PAGE} checks` }
    }
    const [pr, runs, suites, statuses] = await Promise.all([
      forgeGet(doFetch, `${base}/pulls/${number}`, headers),
      list("check-runs", "check_runs"),
      list("check-suites", "check_suites"),
      list("status", "statuses"),
    ])
    if (!pr.ok) return { error: pr.error }
    if ("error" in runs) return runs
    if ("error" in suites) return suites
    if ("error" in statuses) return statuses

    const out: CommitChecks = {
      finished: [], running: [], finishedAt: null,
      head: str(pr.body?.head?.sha).toLowerCase(),
      url: str(pr.body?.html_url) || `${project}#${number}`,
    }
    const done = (name: string, conclusion: unknown, at: unknown) => {
      out.finished.push({ name, conclusion: str(conclusion) || "unknown" })
      const ms = Date.parse(str(at))
      if (Number.isFinite(ms)) out.finishedAt = Math.max(out.finishedAt ?? 0, ms)
    }
    for (const r of runs) {
      const name = str(r?.name) || "check"
      if (r?.status === "completed") done(name, r.conclusion, r.completed_at)
      else out.running.push(name)
    }
    for (const s of suites) {
      const app = str(s?.app?.name) || "workflow"
      const empty = !s?.latest_check_runs_count
      if (s?.status !== "completed") {
        // An app that runs nothing here leaves its suite queued for ever;
        // GitHub Actions makes one only for a workflow it will run.
        if (!out.running.length && (!empty || s?.app?.slug === "github-actions")) out.running.push(`${app} (starting its next check)`)
      } else if (empty && s.conclusion && !PASSED.has(s.conclusion)) {
        // A workflow that could not start has no check of its own.
        done(app, s.conclusion, s.updated_at)
      }
    }
    for (const s of statuses) {
      const name = str(s?.context) || "status"
      // AgentX's own: they wait on a reviewer or a person, not on CI.
      if (name === REVIEW_STATUS_CONTEXT || name === MERGE_POLICY_CONTEXT) continue
      if (s?.state === "pending") out.running.push(name)
      else done(name, s?.state, s?.updated_at)
    }
    return out
  }
}
