// A commit id as a proof link (#2781). Work done in a repo with no git
// remote has no http address to show it done, so a request with several
// deliverables could not close. `commit:<sha>` (or `commit:<sha>@<path>`)
// is accepted when the commit resolves in that repo, checked here and
// now, so it is a fact anyone on this node can check, not a claim. A repo
// with a remote is refused: its http commit URL is the proof, as before.

import { execFileSync } from "node:child_process"
import { isAbsolute, resolve } from "node:path"

const COMMIT_LINK = /^commit:([0-9a-f]{7,40})(?:@(\S+))?$/i
const GIT_TIMEOUT_MS = 3_000
const PATH_MAX = 500

export const COMMIT_LINK_HINT = "commit:<sha> (7 to 40 hex characters) or commit:<sha>@<repo path>, for a repo with no remote"

/** The sha and optional repo path of a `commit:` link, or null when the
 *  link is not one. */
export function parseCommitLink(link: string): { sha: string; repo: string | null } | null {
  const m = (link ?? "").trim().match(COMMIT_LINK)
  if (!m) return null
  return { sha: m[1].toLowerCase(), repo: m[2] ?? null }
}

/** Whether `link` looks like it was meant as a commit link. */
export function isCommitLink(link: string): boolean {
  return /^commit:/i.test((link ?? "").trim())
}

/** Checks one commit link. Null when it holds, else why not. */
export type CommitProofCheck = (agentId: string, link: string) => string | null

type Git = (dir: string, args: string[]) => string

const runGit: Git = (dir, args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", timeout: GIT_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"] }).trim()

/** The check a daemon hands to the requests API: the repo is the path the
 *  link names (relative paths from the agent's workspace) or else the
 *  agent's own workspace. */
export function commitProofChecker(workspaceOf: (agentId: string) => string | null, git: Git = runGit): CommitProofCheck {
  return (agentId, link) => {
    const c = parseCommitLink(link)
    if (!c) return `a commit proof is written ${COMMIT_LINK_HINT}`
    const workspace = workspaceOf(agentId)
    if (c.repo && c.repo.length > PATH_MAX) return `the repo path is longer than ${PATH_MAX} characters`
    if (!c.repo && !workspace) return `${agentId} has no workspace on this node: name the repo as commit:${c.sha}@<repo path>`
    const dir = c.repo ? (isAbsolute(c.repo) ? c.repo : resolve(workspace ?? "/", c.repo)) : workspace!
    let top: string
    try { top = git(dir, ["rev-parse", "--show-toplevel"]) } catch { return `${dir} is not a git repo on this node` }
    let remotes = ""
    try { remotes = git(top, ["remote"]) } catch { return `could not read the remotes of ${top}` }
    if (remotes) {
      return `${top} has a remote (${remotes.split(/\s+/)[0]}): push the commit and give its http(s) commit URL as the proof`
    }
    try { git(top, ["cat-file", "-e", `${c.sha}^{commit}`]) } catch { return `commit ${c.sha} is not in ${top}` }
    return null
  }
}
