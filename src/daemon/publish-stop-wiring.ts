import { createHash } from "crypto"
import { existsSync, lstatSync, readFileSync, statSync } from "fs"
import { dirname, join } from "path"
import { execProcess, type ExecFn } from "@/agents/spec-tests"
import { resolveGitlabTokenForAgent } from "@/channels/gitlab-token"
import type { DaemonConfig } from "@/daemon/config"
import { recordGateEvent, type GateEvent } from "@/gates/events"
import type { WorkVersionStore } from "@/precedents/work-versions"
import { githubForge, gitlabForge, type ForgeReader } from "@/publish-stop/change"
import type { DeployCommand, Forge, MergeCommand, PushCommand } from "@/publish-stop/command"
import { NotPublishable, PublishStop, type Located } from "@/publish-stop/service"
import { projectOfRemote } from "@/resume/branches"

// --- The publish stop in the daemon (#3727) ---
//
// Finds the change behind a merge, push or deploy command. Settings and
// tokens are read at every call, so a change needs no restart.

const GIT_TIMEOUT_MS = 5_000
/** More commits than this in one push: the last ones name the work. */
const COMMITS_MAX = 50

const notAlone = (ref: string, after: string) => new NotPublishable(ref,
  `the deploy comes after "${after}" in the same command, which may change the files`, "run the deploy as a command of its own, after the rest is done.")

export function createPublishStop(opts: {
  root: string
  config: () => DaemonConfig
  githubToken: (repo: string) => Promise<string | undefined>
  versions: () => WorkVersionStore | undefined
  log: (msg: string) => void
  record?: (event: GateEvent) => void
  exec?: ExecFn
  fetchImpl?: typeof fetch
}): PublishStop {
  const exec = opts.exec ?? execProcess
  const projects = () => opts.config().precedents.publishStop.map((p) => (typeof p === "string" ? { project: p, deploy: [] } : p))
  const entriesOf = (project: string) => projects().filter((p) => p.project.toLowerCase() === project.toLowerCase())
  const listed = (project: string) => entriesOf(project).length > 0

  async function git(dir: string, ...args: string[]): Promise<string> {
    const r = await exec("git", ["-C", dir, ...args], { cwd: dir, timeoutMs: GIT_TIMEOUT_MS })
    if (r.code !== 0) throw new Error(`git ${args[0]} failed in the folder of the command`)
    return r.stdout.trim()
  }

  function forgeOf(kind: Forge, agentId: string): ForgeReader {
    if (kind === "github") return githubForge(opts.githubToken, opts.fetchImpl)
    const host = opts.config().channels.gitlab?.host
    if (!host) throw new Error("GitLab is not set up")
    return gitlabForge(host, () => resolveGitlabTokenForAgent(opts.config(), agentId).token, opts.fetchImpl)
  }

  async function remoteOf(dir: string, remote = "origin"): Promise<{ project: string; forge: Forge }> {
    const address = /[:/]/.test(remote) ? remote : await git(dir, "remote", "get-url", remote)
    const project = projectOfRemote(address)
    if (!project) throw new Error("the repository of the command is not known")
    return { project, forge: /\bgithub\.com\b/i.test(address) ? "github" : "gitlab" }
  }

  const currentBranch = (dir: string) => git(dir, "rev-parse", "--abbrev-ref", "HEAD")

  async function locateMerge(c: MergeCommand, agentId: string): Promise<Located | null> {
    const project = c.project ?? (await remoteOf(c.dir)).project
    // GitLab also takes a project's own number: its name is known once read.
    const byNumber = /^\d+$/.test(project)
    if (!byNumber && !listed(project)) return null
    const forge = forgeOf(c.forge, agentId)
    const branch = c.number ? undefined : c.branch ?? await currentBranch(c.dir)
    const change = await forge.change(project, { number: c.number, branch })
    if (!change.live || !listed(change.project)) return null
    return { change, forge, number: Number(/\d+$/.exec(change.ref)?.[0]) }
  }

  async function locatePush(c: PushCommand, agentId: string): Promise<Located | null> {
    const { project, forge: kind } = await remoteOf(c.dir, c.remote)
    if (!listed(project)) return null
    const forge = forgeOf(kind, agentId)
    const [live, here] = await Promise.all([forge.defaultBranch(project), currentBranch(c.dir)])
    const refs = c.refs.length ? c.refs : [{ source: "HEAD", target: "HEAD" }]
    const pushed = refs.find((r) => (r.target === "HEAD" ? here : r.target) === live)
    if (!pushed) return null
    const range = `refs/remotes/${c.remote && !/[:/]/.test(c.remote) ? c.remote : "origin"}/${live}..${pushed.source}`
    const [head, text] = await Promise.all([
      git(c.dir, "rev-parse", `${pushed.source}^{commit}`),
      git(c.dir, "log", `--max-count=${COMMITS_MAX}`, "--format=%B", range),
    ])
    // Nothing new is pushed.
    if (!text) return null
    const title = text.split("\n")[0]
    return { forge, change: { ref: `${project}@${live}`, project, title, text, branch: here, head, url: "", live: true } }
  }

  /** The folder a deploy sends from: a path in the command, else where it
   *  runs. Null: all of them belong to projects that do not list it. */
  async function folderOf(c: DeployCommand) {
    let unknown = c.dynamic
    const named = c.paths.filter((p) => existsSync(p)).map((p) => (statSync(p).isDirectory() ? p : dirname(p)))
    for (const dir of new Set([...named, c.dir])) {
      const at = await remoteOf(dir).catch(() => null)
      if (!at) unknown = true
      else if (entriesOf(at.project).some((p) => p.deploy.some((d) => c.rules.includes(d)))) return { ...at, dir }
    }
    if (c.after && !existsSync(c.dir)) throw notAlone(c.dir, c.after)
    if (unknown) throw new Error("the project of the deploy command is not known")
    return null
  }

  async function locateDeploy(c: DeployCommand, agentId: string): Promise<Located | null> {
    const at = await folderOf(c)
    if (!at) return null
    const { project, dir } = at
    // The check runs before the line does, so it would read the old files.
    if (c.after) throw notAlone(project, c.after)
    if (await git(dir, "status", "--porcelain")) {
      throw new NotPublishable(project, `the folder of ${project} has changes that are not committed, so there is no version to compare`,
        "commit it first, then run the same command again.")
    }
    const forge = forgeOf(at.forge, agentId)
    const [head, branch, onForge] = await Promise.all([
      git(dir, "rev-parse", "HEAD"), currentBranch(dir), git(dir, "branch", "-r", "--contains", "HEAD"),
    ])
    const from = onForge ? await forge.changeWith(project, head) : null
    if (from) {
      const change = await forge.change(project, { number: from.number })
      return { change: { ...change, head, live: true }, forge, number: from.number, same: from.head }
    }
    // No change made this commit: its messages name the work, as for a push.
    const range = `refs/remotes/origin/${await forge.defaultBranch(project)}..HEAD`
    const ahead = await git(dir, "log", "-1", "--format=%H", range).catch(() => "")
    const commits = ahead ? [`--max-count=${COMMITS_MAX}`, range] : ["-1", "HEAD"]
    const text = await git(dir, "log", "--format=%B", ...commits)
    return {
      forge, files: () => fileHashes(dir, commits),
      change: { ref: `${project}@${branch}`, project, title: text.split("\n")[0], text, branch, head, url: "", live: true },
    }
  }

  /** SHA-256 of the files these commits changed, as they are in the folder. */
  async function fileHashes(dir: string, commits: string[]): Promise<string[]> {
    const [top, names] = await Promise.all([
      git(dir, "rev-parse", "--show-toplevel"),
      git(dir, "log", "--first-parent", "--name-only", "-z", "--format=", ...commits),
    ])
    const files = [...new Set(names.split("\0").map((n) => n.trim()).filter(Boolean))].map((n) => join(top, n))
    return files.filter((f) => lstatSync(f, { throwIfNoEntry: false })?.isFile())
      .map((f) => createHash("sha256").update(readFileSync(f)).digest("hex"))
  }

  return new PublishStop({
    root: opts.root,
    enabled: () => opts.config().precedents.publishStop.length > 0,
    deploys: () => projects().flatMap((p) => p.deploy),
    cardSettings: () => opts.config().approvals,
    store: opts.versions,
    locate: (c, agentId) => (c.kind === "merge" ? locateMerge(c, agentId) : c.kind === "push" ? locatePush(c, agentId) : locateDeploy(c, agentId)),
    record: opts.record ?? recordGateEvent,
    log: opts.log,
  })
}
