import type { ExecFn } from "@/agents/spec-tests"
import type { LocalBranch, WorkRef } from "./types"

// --- Branches on this computer that look like the same work (#3727) ---
//
// Work can wait on a branch nobody pushed. Only the names and dates of
// branches are read, never what is in them. The branch of an issue is often
// in another repository (the page of a product, in the website's), so every
// checkout AgentX knows is looked at.

const GIT_TIMEOUT_MS = 4_000

/** `group/project` of an origin address, lower-cased. */
export function projectOfRemote(remote: string): string | undefined {
  const m = /^(?:[a-z+]+:\/\/[^/]+\/|[^/:]+:)(.+?)(?:\.git)?\/?$/i.exec(remote.trim())
  return m?.[1].toLowerCase()
}

const hasNumber = (name: string, n: number) => new RegExp(`(?:^|/|issue-)${n}(?:-|$)`).test(name)

/** A branch belongs to the work when it carries the number of one of its
 *  issues; in another repository, when it also carries the project's name. */
export function isBranchOf(branch: { project: string; name: string }, project: string, refs: readonly WorkRef[]): boolean {
  const numbered = refs.some((r) => !r.change && hasNumber(branch.name, r.number))
  if (!numbered) return false
  if (branch.project === project.toLowerCase()) return true
  const slug = project.toLowerCase().split("/").pop()!
  // "agentx/issue-7" is how task branches are named in every repository.
  const name = branch.name.toLowerCase().replace(/^agentx\//, "")
  return `-${name.replace(/[/_]/g, "-")}-`.includes(`-${slug.replace(/_/g, "-")}-`)
}

async function git(exec: ExecFn, dir: string, args: string[]): Promise<string | null> {
  const r = await exec("git", ["-C", dir, ...args], { cwd: dir, timeoutMs: GIT_TIMEOUT_MS })
  return r.code === 0 ? r.stdout : null
}

/** The branches of one checkout that are not in its default branch yet. */
async function branchesIn(dir: string, exec: ExecFn): Promise<LocalBranch[]> {
  const remote = await git(exec, dir, ["remote", "get-url", "origin"])
  const project = remote && projectOfRemote(remote)
  if (!project) return []
  const list = ["for-each-ref", "--format=%(committerdate:unix) %(refname:short)", "refs/heads"]
  const out = await git(exec, dir, [...list, "--no-merged=refs/remotes/origin/HEAD"]) ?? await git(exec, dir, list)
  return (out ?? "").split("\n").filter(Boolean).map((line) => {
    const cut = line.indexOf(" ")
    return { project, name: line.slice(cut + 1), at: Number(line.slice(0, cut)) * 1000 }
  })
}

/** Every branch of the checkouts, once each, newest first. A folder that is
 *  gone or is no checkout gives none. */
export async function localBranches(dirs: readonly string[], exec: ExecFn): Promise<LocalBranch[]> {
  const found = new Map<string, LocalBranch>()
  for (const list of await Promise.all([...new Set(dirs)].map((d) => branchesIn(d, exec)))) {
    for (const b of list) {
      const key = `${b.project}:${b.name}`
      if ((found.get(key)?.at ?? -1) < b.at) found.set(key, b)
    }
  }
  return [...found.values()].sort((a, b) => b.at - a.at)
}
