import type { AgentRegistry } from "@/agents/registry"
import { execProcess, type ExecFn } from "@/agents/spec-tests"
import { resolveGitlabTokenForAgent } from "@/channels/gitlab-token"
import type { DaemonConfig } from "@/daemon/config"
import type { WorkVersionStore } from "@/precedents/work-versions"
import { localBranches } from "@/resume/branches"
import { githubReader } from "@/resume/github"
import { gitlabReader } from "@/resume/gitlab"
import { ResumeService } from "@/resume/service"
import type { ResumeInput } from "@/resume/target"
import type { WorkReader } from "@/resume/types"

// --- The resume brief in the daemon (#3727) ---
//
// Settings and tokens are read at every call, so a change needs no restart.

export function attachResumeBrief(opts: {
  config: () => DaemonConfig
  githubToken: (repo: string) => Promise<string | undefined>
  /** The checkouts on this computer AgentX knows. */
  checkoutDirs: () => string[]
  /** What the owner was shown and said (#3727); undefined with no database. */
  versions?: () => WorkVersionStore | undefined
  registry: Pick<AgentRegistry, "setResumeBrief">
  log: (msg: string) => void
  exec?: ExecFn
  fetchImpl?: typeof fetch
}): ResumeService {
  const service = new ResumeService({
    readersFor: (project, input) => readersFor(project, input),
    branches: () => localBranches(opts.checkoutDirs(), opts.exec ?? execProcess),
    versions: (works) => opts.versions?.()?.of(works) ?? [],
    enabled: () => {
      const p = opts.config().precedents
      return p.enabled && p.resume
    },
    log: opts.log,
  })

  /** GitHub alone for a project known to be there, GitLab alone for its own
   *  issue chats; else both, GitLab first. */
  async function readersFor(project: string, input: ResumeInput): Promise<WorkReader[]> {
    const config = opts.config()
    const host = config.channels.gitlab?.host
    const token = () => resolveGitlabTokenForAgent(opts.config(), input.agentId).token
    const gitlab = host && token() ? [gitlabReader(host, token, opts.fetchImpl)] : []
    if (input.channel === "gitlab") return gitlab
    const github = await opts.githubToken(project) ? [githubReader(opts.githubToken, opts.fetchImpl)] : []
    const onGitHub = input.channel === "github" || config.precedents.repos.some((r) => r.toLowerCase() === project.toLowerCase())
    return onGitHub ? github : [...gitlab, ...github]
  }

  opts.registry.setResumeBrief((input, resumed) => service.brief(input, resumed))
  return service
}
