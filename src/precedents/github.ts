import { changedFiles, restCall, type RestCall } from "@/quality/review-gate-github"
import { areasOfText } from "./areas"
import type { MergedPr } from "./cards"
import type { OpenIssue } from "./store"

// --- What the precedent cards read from GitHub (#2619) ---

export interface PrecedentGitHub {
  /** One merged PR with its changed files; null when it is not merged. */
  mergedPr(repo: string, number: number): Promise<MergedPr | null>
  /** PRs merged at or after `since`, newest first, at most `max`. */
  mergedSince(repo: string, since: number, max?: number): Promise<MergedPr[]>
  /** Every open issue (not PRs), at most `max`. */
  openIssues(repo: string, max?: number): Promise<OpenIssue[]>
  /** An issue's title and body, for a replay. */
  issue(repo: string, number: number): Promise<{ title: string; body: string; url: string }>
  /** A file on the default branch, or null when it is not there. */
  file(repo: string, path: string): Promise<{ text: string; url: string } | null>
}

const PAGE = 100

export function openIssueOf(repo: string, i: { number: number; title?: string; body?: string | null; html_url?: string }): OpenIssue {
  const title = i.title ?? ""
  return { repo, number: i.number, title, areas: areasOfText(`${title}\n${i.body ?? ""}`), link: i.html_url ?? `https://github.com/${repo}/issues/${i.number}` }
}

export function createPrecedentGitHub(tokenFor: (repo: string) => Promise<string | undefined>, fetchImpl: typeof fetch = fetch): PrecedentGitHub {
  const call: RestCall = restCall(tokenFor, fetchImpl)
  const json = async (repo: string, path: string): Promise<any> => (await call(repo, path)).json()
  const withFiles = async (repo: string, pr: any): Promise<MergedPr> => ({
    repo, number: pr.number, title: pr.title ?? "", url: pr.html_url, mergedAt: Date.parse(pr.merged_at), files: await changedFiles(call, repo, pr.number),
  })

  return {
    async mergedPr(repo, number) {
      const pr = await json(repo, `/repos/${repo}/pulls/${number}`)
      return pr.merged_at ? withFiles(repo, pr) : null
    },

    async mergedSince(repo, since, max = 2000) {
      const out: MergedPr[] = []
      // Sorted by last update: a PR merged after `since` was updated after it too.
      for (let page = 1; page <= 20 && out.length < max; page++) {
        const rows = await json(repo, `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE}&page=${page}`) as any[]
        for (const pr of rows) {
          if (pr.merged_at && Date.parse(pr.merged_at) >= since && out.length < max) out.push(await withFiles(repo, pr))
        }
        if (rows.length < PAGE || rows.every((pr) => Date.parse(pr.updated_at) < since)) break
      }
      return out.sort((a, b) => b.mergedAt - a.mergedAt)
    },

    async openIssues(repo, max = 1000) {
      const out: OpenIssue[] = []
      for (let page = 1; page <= 20 && out.length < max; page++) {
        const rows = await json(repo, `/repos/${repo}/issues?state=open&per_page=${PAGE}&page=${page}`) as any[]
        for (const i of rows) if (!i.pull_request) out.push(openIssueOf(repo, i))
        if (rows.length < PAGE) break
      }
      return out.slice(0, max)
    },

    async issue(repo, number) {
      const i = await json(repo, `/repos/${repo}/issues/${number}`)
      return { title: i.title ?? "", body: i.body ?? "", url: i.html_url }
    },

    async file(repo, path) {
      try {
        const f = await json(repo, `/repos/${repo}/contents/${path}`)
        return { text: Buffer.from(f.content ?? "", "base64").toString("utf8"), url: f.html_url }
      } catch (e: any) {
        if (/: 404$/.test(e?.message ?? "")) return null
        throw e
      }
    },
  }
}
