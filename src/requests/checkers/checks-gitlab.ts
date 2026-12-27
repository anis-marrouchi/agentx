import { REVIEW_STATUS_CONTEXT } from "@/quality/review-gate"
import { MERGE_POLICY_CONTEXT } from "@/quality/merge-policy"
import type { CommitChecks } from "./checks"
import { forgeGet, forgeHeaders, type ForgeConnectors } from "./issue"

// --- The checks of a GitLab merge request at one commit (#3881) ---
//
// The merge request's pipelines are read, and each job of those that ran for
// the commit is a check. Which pipelines count:
//   - the newest of each ref: running a pipeline again replaces the old one;
//   - a canceled one only when no newer pipeline ran for the commit: GitLab
//     cancels the branch pipeline a merge request pipeline makes redundant;
//   - a merged-result pipeline runs on a commit GitLab makes, whose parent is
//     the commit that was pushed.
// How a job counts:
//   - failed or canceled but allowed to fail: passed, as GitLab counts it;
//   - manual and allowed to fail: optional, left out;
//   - manual and not allowed to fail: the pipeline stops there until a person
//     starts it. Nothing else will finish, so the agent is told now.

const PER_PAGE = 100
const PAGES_MAX = 10
/** Merged-result commits looked up in one read, newest first. */
const MERGED_MAX = 10

const ACTIVE = new Set(["pending", "running", "preparing", "waiting_for_resource", "scheduled", "canceling"])
const ENDED = new Set(["success", "failed", "canceled", "skipped", "manual"])

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

export async function gitlabChecks(
  connectors: ForgeConnectors, doFetch: typeof fetch, project: string, number: number, commit: string,
): Promise<CommitChecks | { error: string }> {
  const c = connectors.gitlab
  if (!c) return { error: "no gitlab connector on this node (channels.gitlab or requests.checkers.gitlab)" }
  const api = `${c.url.replace(/\/$/, "")}/api/v4/projects`
  const headers = forgeHeaders("gitlab", connectors)
  const get = (path: string) => forgeGet(doFetch, `${api}/${path}`, headers)
  const list = async (path: string): Promise<any[] | { error: string }> => {
    const out: any[] = []
    for (let page = 1; page <= PAGES_MAX; page++) {
      const res = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}&page=${page}`)
      if (!res.ok) return { error: res.error }
      const items = Array.isArray(res.body) ? res.body : []
      out.push(...items)
      if (items.length < PER_PAGE) return out
    }
    return { error: `${project}!${number} has more than ${PAGES_MAX * PER_PAGE} pipelines or jobs` }
  }

  const mrPath = `${encodeURIComponent(project)}/merge_requests/${number}`
  const [mr, all] = await Promise.all([get(mrPath), list(`${mrPath}/pipelines`)])
  if (!mr.ok) return { error: mr.error }
  if ("error" in all) return all

  // A fork's pipelines run in the fork: each names its project.
  const home = (p: any) => encodeURIComponent(String(p?.project_id ?? project))
  const newest = all.filter((p) => Number.isInteger(p?.id)).sort((a, b) => b.id - a.id)
  const pipelines: any[] = []
  const refs = new Set<string>()
  let lookups = 0
  for (const p of newest) {
    // The job that started a child pipeline stands for it in the parent.
    if (p.source === "parent_pipeline") continue
    // Statuses posted from outside may make a pipeline of their own.
    const ref = str(p.ref)
    const key = `${home(p)} ${ref} ${p.source === "external"}`
    if (refs.has(key)) continue
    if (str(p.sha).toLowerCase() !== commit) {
      if (!/^refs\/merge-requests\/\d+\/(merge|train)$/.test(ref) || lookups >= MERGED_MAX) continue
      lookups++
      const made = await get(`${home(p)}/repository/commits/${encodeURIComponent(str(p.sha))}`)
      // Not found: GitLab dropped the commit of an old run.
      if (!made.ok && made.status === 404) continue
      if (!made.ok) return { error: made.error }
      const parents: unknown[] = Array.isArray(made.body?.parent_ids) ? made.body.parent_ids : []
      if (!parents.some((s) => str(s).toLowerCase() === commit)) continue
    }
    refs.add(key)
    if ((p.status === "canceled" || p.status === "canceling") && pipelines.length) continue
    pipelines.push(p)
  }

  const out: CommitChecks = {
    finished: [], running: [], waiting: [], finishedAt: null,
    head: str(mr.body?.sha).toLowerCase(),
    url: str(mr.body?.web_url) || `${project}!${number}`,
    commits: [...new Set(pipelines.map((p) => str(p.sha).toLowerCase()))],
  }
  const read = await Promise.all(pipelines.map((p) => list(`${home(p)}/repository/commits/${p.sha}/statuses?pipeline_id=${p.id}`)))
  for (const [i, p] of pipelines.entries()) {
    const rows = read[i]
    if ("error" in rows) return rows
    // A GitLab that does not know the pipeline_id filter sends every job of
    // the commit.
    const jobs = rows.filter((j) => j?.pipeline_id === undefined || j.pipeline_id === p.id)
    addPipeline(out, p, jobs)
  }
  return out
}

function addPipeline(out: CommitChecks, p: any, rows: any[]): void {
  const label = `pipeline ${p.id}`
  // AgentX's own: they wait on a reviewer or a person, not on CI.
  const own = rows.filter((j) => j?.name === REVIEW_STATUS_CONTEXT || j?.name === MERGE_POLICY_CONTEXT)
  const jobs = rows.filter((j) => !own.includes(j))
  if (own.length && !jobs.length) return

  const blocked = jobs.filter((j) => j?.status === "manual" && !j.allow_failure)
  // An own status that is not green moves the pipeline's state too, so then
  // only the jobs count.
  const ownHolds = own.some((j) => j?.status !== "success")
  const running: string[] = []
  let red = false
  for (const j of jobs) {
    const name = str(j?.name) || "job"
    const status = str(j?.status)
    if (status === "manual") continue
    // Created: its turn has not come. Behind a manual job it does not come.
    if (status === "created" && (p.status === "manual" || (blocked.length && ownHolds))) continue
    if (ACTIVE.has(status) || !ENDED.has(status)) { running.push(name); continue }
    const bad = status === "failed" || status === "canceled"
    if (bad && !j.allow_failure) red = true
    out.finished.push({ name, conclusion: bad && j.allow_failure ? "success" : status })
    const at = Date.parse(str(j.finished_at))
    if (Number.isFinite(at)) out.finishedAt = Math.max(out.finishedAt ?? 0, at)
  }
  // The pipeline's own state, for what its jobs do not show: one that could
  // not start, or whose next job is not there yet.
  if (!running.length && !ownHolds) {
    if (!ENDED.has(p.status)) {
      running.push(`${label} (${str(p.status) || "starting"})`)
    } else if (!red && (p.status === "failed" || p.status === "canceled" || !jobs.length)) {
      if (p.status === "manual") out.waiting!.push(label)
      else out.finished.push({ name: label, conclusion: p.status })
    }
  }
  out.running.push(...running)
  out.waiting!.push(...blocked.map((j) => str(j?.name) || "job"))
}
