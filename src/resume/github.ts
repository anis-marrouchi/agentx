import { restCall } from "@/quality/review-gate-github"
import type { ResumeChange, ResumeComment, WorkReader, WorkRecord } from "./types"

// --- An issue or pull request with its comments, links and changes, from GitHub ---
//
// The timeline holds both the comments and the issues and pull requests
// that mention this one. It is oldest first, so a long one is read from
// its last pages.

const PAGES = 2
const TIMEOUT_MS = 10_000
const time = (v: unknown) => Date.parse(String(v ?? "")) || 0

function changeOf(i: any, repo: string): ResumeChange {
  const merged = i.pull_request?.merged_at
  const state = merged ? "merged" : i.state === "closed" ? "closed" : i.draft ? "draft" : "open"
  return {
    ref: `${repo}#${i.number}`, project: repo, title: i.title ?? "", by: i.user?.login ?? "?", state,
    at: time(merged || i.created_at), url: i.html_url ?? "",
  }
}

const lastPage = (link: string | null) => Number(/[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(link ?? "")?.[1] ?? 1)

export function githubReader(tokenFor: (repo: string) => Promise<string | undefined>, fetchImpl: typeof fetch = fetch): WorkReader {
  const call = restCall(tokenFor, fetchImpl)
  return async (project, ref): Promise<WorkRecord> => {
    const get = (path: string) => call(project, `/repos/${project}/issues/${ref.number}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    const [item, first] = await Promise.all([get("").then((r) => r.json() as Promise<any>), get("/timeline?per_page=100")])
    const last = lastPage(first.headers.get("link"))
    const pages = Array.from({ length: Math.min(PAGES, last - 1) }, (_, i) => last - i)
    const rest = await Promise.all(pages.map(async (p) => (await get(`/timeline?per_page=100&page=${p}`)).json() as Promise<any[]>))
    const events = [...await first.json() as any[], ...rest.flat()]

    const comments: ResumeComment[] = events.filter((e) => e.event === "commented" || (e.event === "reviewed" && e.body))
      .map((e) => ({ at: time(e.created_at ?? e.submitted_at), by: (e.user ?? e.actor)?.login ?? "?", text: e.body ?? "", url: e.html_url ?? "" }))
    const sources = events.filter((e) => e.event === "cross-referenced" && e.source?.issue).map((e) => e.source.issue)
    const repoOf = (i: any) => String(i.repository?.full_name ?? project)
    const changes = sources.filter((i) => i.pull_request).map((i) => changeOf(i, repoOf(i)))
    if (item.pull_request) changes.unshift(changeOf(item, project))
    const links = sources.filter((i) => !i.pull_request && repoOf(i).toLowerCase() === project.toLowerCase())
      .map((i) => ({ number: i.number as number, change: false }))
    const between = last - 1 - pages.length
    return {
      ref, title: item.title ?? "", url: item.html_url ?? "", comments, changes, links,
      ...(between > 0 ? { skipped: `${between} middle page${between > 1 ? "s" : ""} of its history, about ${between * 100} entries` } : {}),
    }
  }
}
