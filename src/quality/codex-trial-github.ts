import { execFile } from "child_process"
import { markBody } from "@/channels/outbound-marker"
import type { CodexTrialGitHub } from "./codex-trial-pr"
import { changedFiles, createReviewGateGitHub, restCall } from "./review-gate-github"

// GitHub calls for the Codex trial gate (#2891). Labels need `issues: write`
// on the App; the commit status, `statuses: write`.

export function createCodexTrialGitHub(
  tokenFor: (repo: string) => Promise<string | undefined>,
  fetchImpl: typeof fetch = fetch,
): CodexTrialGitHub {
  const gate = createReviewGateGitHub(tokenFor, fetchImpl)
  const call = restCall(tokenFor, fetchImpl)
  return {
    async findOpenPR(repo, branch) {
      const head = encodeURIComponent(`${repo.split("/")[0]}:${branch}`)
      const rows = await (await call(repo, `/repos/${repo}/pulls?state=open&head=${head}`)).json() as any[]
      return rows[0]?.number ?? null
    },
    getPullRequest: (repo, number) => gate.getPullRequest(repo, number),
    // Old paths too: renaming a UI file away still touches it.
    getChangedFiles: (repo, number) => changedFiles(call, repo, number, true),
    getDiff: (repo, number) => gate.getDiff(repo, number),
    getChecks: (repo, sha) => gate.getChecks(repo, sha),
    setStatus: (repo, sha, state, description, context) =>
      call(repo, `/repos/${repo}/statuses/${sha}`, { method: "POST", body: JSON.stringify({ state, description, context }) }).then(() => undefined),
    async addLabel(repo, number, label) {
      await call(repo, `/repos/${repo}/issues/${number}/labels`, { method: "POST", body: JSON.stringify({ labels: [label] }) })
    },
    async comment(repo, number, body) {
      await call(repo, `/repos/${repo}/issues/${number}/comments`, { method: "POST", body: JSON.stringify({ body: markBody(body, "codex-gate") }) })
    },
  }
}

/** `owner/name` of a GitHub remote URL; null for any other host. */
export function githubRepoOf(remote: string): string | null {
  return remote.trim().match(/^(?:https:\/\/(?:[^@/]+@)?github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] ?? null
}

/** The GitHub repository and branch checked out in `cwd`, or null. */
export async function branchOf(cwd: string): Promise<{ repo: string; branch: string } | null> {
  const git = (...args: string[]) => new Promise<string>((resolve) => {
    execFile("git", ["-C", cwd, ...args], { timeout: 10_000 }, (err, out) => resolve(err ? "" : out.trim()))
  })
  const branch = await git("rev-parse", "--abbrev-ref", "HEAD")
  const repo = githubRepoOf(await git("remote", "get-url", "origin"))
  return repo && branch && branch !== "HEAD" && branch !== "main" && branch !== "master" ? { repo, branch } : null
}
