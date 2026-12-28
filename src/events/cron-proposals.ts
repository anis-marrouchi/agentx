import type { CronJobState } from "@/crons/types"
import type { ListenerInput } from "./listeners"

// --- Schedules to listeners: one proposal per cron (#3194 PR 7, S6) ---
//
// Many schedules wake their agent only to look at an issue, a merge
// request or a hand-off and see whether it moved. Since PR 2 those moves
// are events (`issue.commented`, `mr.labeled`, `handoff.answered`), and
// since PR 3 an agent can listen to them. This reads each cron of one
// agent and, where its prompt names such a thing exactly, proposes the
// listener that would wake the agent when it moves.
//
// It only proposes. Nothing here adds a listener or changes a cron: the
// paused crons stay paused, and the owner agent decides each one (R5, "a
// schedule wakes an agent"). Adopting one is `agentx_listen add` with the
// proposal's fields.
//
// Only exact refs count. A bare `#12` names no project, so it gets no
// proposal: the line says why. A GitHub number does not say whether it is
// an issue or a pull request, so its listener hears both (#3881); GitHub
// label changes are not on the bus.

export interface CronProposal {
  cronId: string
  agent: string
  schedule: string
  enabled: boolean
  /** The listener to add, or null when none fits. */
  listener: ListenerInput | null
  /** One plain line: what the listener would hear, or why there is none. */
  reason: string
}

type CronLike = Pick<CronJobState, "id" | "agent" | "schedule" | "enabled" | "prompt"> &
  Partial<Pick<CronJobState, "command" | "endedAt" | "runAt" | "home">>

/** Most refs one proposed listener carries. */
export const PROPOSAL_REFS_MAX = 5

const GITLAB_URL_RE = /https?:\/\/[^\s/]+\/((?:[\w.-]+\/)+[\w.-]+)\/-\/(issues|merge_requests)\/(\d+)/gi
const GITHUB_URL_RE = /https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/gi
const REF_RE = /(?<![\w./-])((?:[a-z0-9][\w.-]*\/)+[\w.-]*[a-z0-9])([#!])(\d+)\b/gi
// The whole id, `dlg-<base36 time>-<8 hex>` (a2a/delegation.ts): refs match
// exactly, so a shortened one would never be heard.
const HANDOFF_RE = /\bdlg-[a-z0-9]{6,}-[0-9a-f]{8}\b/gi
const BARE_RE = /(?<![\w/])#\d+\b/

export interface PromptRefs {
  issues: string[]
  mrs: string[]
  handoffs: string[]
  github: string[]
  bare: boolean
}

/** The exact refs one prompt names, in the form the event log writes
 *  them (`group/project#12`, `group/project!3`, a hand-off id). */
export function promptRefs(text: string, gitHubRepos: ReadonlySet<string> = new Set()): PromptRefs {
  const issues = new Set<string>()
  const mrs = new Set<string>()
  const github = new Set<string>()
  const handoffs = new Set<string>()
  let rest = text
  rest = rest.replace(GITHUB_URL_RE, (_m, repo: string, n: string) => {
    github.add(`${repo.toLowerCase()}#${n}`)
    return " "
  })
  rest = rest.replace(GITLAB_URL_RE, (_m, project: string, what: string, n: string) => {
    ;(what.toLowerCase() === "issues" ? issues : mrs).add(`${project.toLowerCase()}${what.toLowerCase() === "issues" ? "#" : "!"}${n}`)
    return " "
  })
  rest = rest.replace(REF_RE, (_m, project: string, mark: string, n: string) => {
    const p = project.toLowerCase()
    if (gitHubRepos.has(p)) github.add(`${p}${mark}${n}`)
    else (mark === "#" ? issues : mrs).add(`${p}${mark}${n}`)
    return " "
  })
  for (const m of rest.match(HANDOFF_RE) ?? []) handoffs.add(m.toLowerCase())
  return { issues: [...issues], mrs: [...mrs], handoffs: [...handoffs], github: [...github], bare: BARE_RE.test(rest) }
}

/** A listener id from a cron id: lower case, the listener id alphabet,
 *  at most 64 characters. */
export function proposalId(cronId: string): string {
  const slug = cronId.toLowerCase().replace(/[^a-z0-9._:-]+/g, "-").replace(/^[^a-z0-9]+/, "")
  return `cron:${slug}`.slice(0, 64)
}

/** The proposal for one cron. */
export function proposeForCron(cron: CronLike, gitHubRepos: ReadonlySet<string> = new Set()): CronProposal {
  const base = { cronId: cron.id, agent: cron.agent, schedule: cron.schedule, enabled: cron.enabled }
  if (cron.command) return { ...base, listener: null, reason: "runs a script, not an agent: it must wake its agent first (schedule rule)" }
  const refs = promptRefs(`${cron.prompt ?? ""} ${cron.home ?? ""}`, gitHubRepos)
  const kinds: string[] = []
  if (refs.issues.length) kinds.push("issue.commented", "issue.labeled")
  if (refs.mrs.length) kinds.push("mr.commented", "mr.labeled")
  if (refs.github.length) kinds.push(...["issue.commented", "pr.commented", "pr.reviewed"].filter((k) => !kinds.includes(k)))
  if (refs.handoffs.length) kinds.push("handoff.answered")
  const all = [...refs.issues, ...refs.mrs, ...refs.github, ...refs.handoffs]
  if (!all.length) {
    const reason = refs.bare
      ? "names only a bare #number, with no project: no exact ref to listen to"
      : "names no issue, merge request or hand-off: it may need its clock (a digest, a report)"
    return { ...base, listener: null, reason }
  }
  const kept = all.slice(0, PROPOSAL_REFS_MAX)
  const more = all.length - kept.length
  return {
    ...base,
    listener: {
      id: proposalId(cron.id),
      kinds,
      refs: kept,
      delivery: "wake",
      why: `instead of the schedule ${cron.id} (${cron.schedule}): wake when ${kept.join(", ")} moves`,
    },
    reason: `wakes on ${refs.issues.length || refs.mrs.length ? "a comment or label" : "a comment or review"} on ${kept.join(", ")}${refs.handoffs.length ? " or the hand-off's answer (it comes only once)" : ""}` +
      `${more > 0 ? `; ${more} more ref${more > 1 ? "s" : ""} left out` : ""}`,
  }
}

/** One agent's proposals, those with a listener first. A one-time job and
 *  a retired job are left out: neither runs again. */
export function cronProposals(crons: CronLike[], agentId: string, gitHubRepos: ReadonlySet<string> = new Set()): CronProposal[] {
  return crons
    .filter((c) => c.agent === agentId && !c.endedAt && !c.runAt)
    .map((c) => proposeForCron(c, gitHubRepos))
    .sort((a, b) => Number(!a.listener) - Number(!b.listener) || a.cronId.localeCompare(b.cronId))
}

/** GitHub repos named in `channels.github.routes` (not `*`), lower case. */
export function gitHubReposOf(routes: Array<{ repo?: string }> | undefined): Set<string> {
  return new Set((routes ?? []).map((r) => String(r.repo ?? "").toLowerCase()).filter((r) => r && r !== "*"))
}

/** One line per proposal, for agentx_listen proposals. */
export function proposalLine(p: CronProposal): string {
  const state = p.enabled ? "on" : "paused"
  if (!p.listener) return `- ${p.cronId} (${state}, ${p.schedule}): no listener, ${p.reason}`
  return `- ${p.cronId} (${state}, ${p.schedule}): ${p.reason}\n  add: id ${p.listener.id}, kinds ${JSON.stringify(p.listener.kinds)}, refs ${JSON.stringify(p.listener.refs)}`
}
