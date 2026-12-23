import { createHash } from "crypto"
import { changedFiles, restCall } from "@/quality/review-gate-github"
import { gitlabGet, gitlabReader } from "@/resume/gitlab"
import { githubReader } from "@/resume/github"
import type { WorkReader } from "@/resume/types"
import type { MergeCommand } from "./command"

// --- The change a publish puts live, read from GitLab or GitHub (#3727) ---

export interface PublishChange {
  /** What is published, as the log and the card name it: `group/project!12`. */
  ref: string
  /** The change as a work item; none for a push. */
  work?: string
  project: string
  title: string
  /** The description, or the messages of the pushed commits. */
  text: string
  branch: string
  head: string
  /** Where the owner can look at it. */
  url: string
  /** Does it go into the branch the project publishes from? */
  live: boolean
}

export interface ForgeReader {
  change(project: string, at: Pick<MergeCommand, "number" | "branch">): Promise<PublishChange>
  defaultBranch(project: string): Promise<string>
  /** SHA-256 of the files it changes, as they are at its commit. */
  fileHashes(change: PublishChange, number: number): Promise<string[]>
  /** The change a commit came from; none when it was pushed without one. */
  changeWith(project: string, commit: string): Promise<CameFrom | null>
  record: WorkReader
  /** Links between issues are set by hand here, not by a mention. */
  linksCount: boolean
}

/** `head`: the last commit of the change, when the commit asked for is what
 *  merging it made. The owner's yes to the one is a yes to the other. */
export interface CameFrom { number: number; head?: string }

function cameFrom(rows: { number: number; head: string; open: boolean; made: unknown[] }[], commit: string): CameFrom | null {
  const merged = rows.find((r) => r.made.includes(commit))
  if (merged) return { number: merged.number, head: merged.head }
  const row = rows.find((r) => r.head === commit) ?? rows.find((r) => r.open) ?? rows[0]
  return row ? { number: row.number } : null
}

/** More files than this is no single page or document to compare. */
const FILES_MAX = 60
const TIMEOUT_MS = 10_000

async function hashAll(files: readonly string[], read: (file: string) => Promise<Response>): Promise<string[]> {
  if (files.length > FILES_MAX) throw new Error(`${files.length} files changed, too many to compare`)
  return Promise.all(files.map(async (f) => createHash("sha256").update(Buffer.from(await (await read(f)).arrayBuffer())).digest("hex")))
}

export function gitlabForge(host: string, token: () => string | undefined, fetchImpl?: typeof fetch): ForgeReader {
  const get = gitlabGet(host, token, fetchImpl)
  const json = async (path: string): Promise<any> => (await get(path)).json()
  const at = (project: string) => `/projects/${encodeURIComponent(project)}`
  const defaultBranch = async (project: string) => String((await json(at(project))).default_branch)
  return {
    linksCount: true,
    defaultBranch,
    record: gitlabReader(host, token, fetchImpl),
    async change(project, { number, branch }) {
      const iid = number ?? (await json(`${at(project)}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch ?? "")}`))[0]?.iid
      if (!iid) throw new Error(`no open merge request of branch ${branch}`)
      const [mr, live] = await Promise.all([json(`${at(project)}/merge_requests/${iid}`), defaultBranch(project)])
      const work = String(mr.references.full).toLowerCase()
      return {
        ref: work, work, project: work.replace(/!\d+$/, ""), title: mr.title ?? "", text: mr.description ?? "",
        branch: mr.source_branch, head: mr.sha, url: mr.web_url, live: mr.target_branch === live,
      }
    },
    async changeWith(project, commit) {
      const rows = await json(`${at(project)}/repository/commits/${commit}/merge_requests?per_page=100`) as any[]
      return cameFrom(rows.map((m) => ({
        number: m.iid, head: m.sha, open: m.state === "opened", made: m.state === "merged" ? [m.merge_commit_sha, m.squash_commit_sha] : [],
      })), commit)
    },
    async fileHashes(change, number) {
      const files = await json(`${at(change.project)}/merge_requests/${number}/diffs?per_page=${FILES_MAX + 1}`) as any[]
      return hashAll(files.filter((f) => !f.deleted_file).map((f) => f.new_path),
        (f) => get(`${at(change.project)}/repository/files/${encodeURIComponent(f)}/raw?ref=${change.head}`))
    },
  }
}

export function githubForge(tokenFor: (repo: string) => Promise<string | undefined>, fetchImpl: typeof fetch = fetch): ForgeReader {
  const call = restCall(tokenFor, fetchImpl)
  const get = (repo: string, path: string, accept?: string) => call(repo, `/repos/${repo}${path}`, { accept, signal: AbortSignal.timeout(TIMEOUT_MS) })
  const json = async (repo: string, path: string): Promise<any> => (await get(repo, path)).json()
  return {
    linksCount: false,
    defaultBranch: async (project) => String((await json(project, "")).default_branch),
    record: githubReader(tokenFor, fetchImpl),
    async change(project, { number, branch }) {
      const owner = project.split("/")[0]
      const n = number ?? (await json(project, `/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch ?? ""}`)}`))[0]?.number
      if (!n) throw new Error(`no open pull request of branch ${branch}`)
      const pr = await json(project, `/pulls/${n}`)
      const work = `${project.toLowerCase()}#${n}`
      return {
        ref: work, work, project: project.toLowerCase(), title: pr.title ?? "", text: pr.body ?? "", branch: pr.head.ref,
        head: pr.head.sha, url: pr.html_url, live: pr.base.ref === pr.base.repo.default_branch,
      }
    },
    async changeWith(project, commit) {
      const rows = await json(project, `/commits/${commit}/pulls?per_page=100`) as any[]
      // An open pull request also has a merge commit, made to test it.
      return cameFrom(rows.map((p) => ({ number: p.number, head: p.head.sha, open: p.state === "open", made: p.merged_at ? [p.merge_commit_sha] : [] })), commit)
    },
    fileHashes: async (change, number) => hashAll(await changedFiles(call, change.project, number),
      (f) => get(change.project, `/contents/${f.split("/").map(encodeURIComponent).join("/")}?ref=${change.head}`, "application/vnd.github.raw")),
  }
}
