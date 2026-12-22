import { execProcess, type ExecFn } from "@/agents/spec-tests"
import { resolveGitlabTokenForAgent } from "@/channels/gitlab-token"
import type { DaemonConfig } from "@/daemon/config"
import { recordGateEvent, type GateEvent } from "@/gates/events"
import type { WorkVersionStore } from "@/precedents/work-versions"
import { githubForge, gitlabForge, type ForgeReader } from "@/publish-stop/change"
import type { Forge, MergeCommand, PushCommand } from "@/publish-stop/command"
import { PublishStop, type Located } from "@/publish-stop/service"
import { projectOfRemote } from "@/resume/branches"

// --- The publish stop in the daemon (#3727) ---
//
// Finds the change behind a merge or push command. Settings and tokens are
// read at every call, so a change needs no restart.

const GIT_TIMEOUT_MS = 5_000
/** More commits than this in one push: the last ones name the work. */
const COMMITS_MAX = 50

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
  const listed = (project: string) => opts.config().precedents.publishStop.some((p) => p.toLowerCase() === project.toLowerCase())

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

  return new PublishStop({
    root: opts.root,
    enabled: () => opts.config().precedents.publishStop.length > 0,
    cardSettings: () => opts.config().approvals,
    store: opts.versions,
    locate: (c, agentId) => (c.kind === "merge" ? locateMerge(c, agentId) : locatePush(c, agentId)),
    record: opts.record ?? recordGateEvent,
    log: opts.log,
  })
}
