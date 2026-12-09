// --- Slack: who may write, which channels, and the setup check (#2118 PR 2) ---
//
// Settings › Channels › Slack sends "Who may write" and "Channels" as typed
// text; parseSlackIds turns it into the lists the adapter reads
// (channels.slack.allowFrom / .channels, slack.ts allowed()). Only ids are
// taken: the adapter compares ids, so a name or @handle would never match
// and the owner would wonder why the bot is silent.
// slackSetupProblems is the doctor check: Slack on, but closed to everyone,
// missing a token, or answering as an agent that does not exist.

/** U… and W… (Enterprise Grid) are people, T… and E… are workspaces. */
const PERSON_OR_TEAM = /^[UWTE][A-Z0-9]{1,20}$/
/** C… public, G… private, D… direct message. */
const CHANNEL = /^[CGD][A-Z0-9]{1,20}$/

export type SlackIdKind = "people" | "channels"

export function parseSlackIds(input: unknown, kind: SlackIdKind): { ids: string[]; error?: string } {
  const parts = Array.isArray(input) ? input.map(String) : String(input ?? "").split(/[\s,]+/)
  const ids = [...new Set(parts.map((p) => p.trim()).filter(Boolean))]
  if (kind === "people" && ids.includes("*") && ids.length > 1) {
    return { ids: [], error: "Use * alone for anyone, or list the ids." }
  }
  for (const id of ids) {
    if (kind === "people" && id !== "*" && !PERSON_OR_TEAM.test(id)) {
      return { ids: [], error: `"${id}" is not a Slack user or team id. Use ids such as U012AB3CD or T012AB3CD, or * for anyone.` }
    }
    if (kind === "channels" && !CHANNEL.test(id)) {
      return { ids: [], error: `"${id}" is not a Slack channel id. Use ids such as C012AB3CD.` }
    }
  }
  return { ids }
}

export interface SlackSetupProblem { severity: "fail" | "warn"; title: string; fix: string }

interface SlackRaw { enabled?: boolean; botToken?: string; appToken?: string; agentBinding?: string; allowFrom?: string[] }

const TOKEN_PREFIX = { botToken: "xoxb-", appToken: "xapp-" } as const

export function slackSetupProblems(
  slack: SlackRaw | undefined,
  agentIds: ReadonlySet<string>,
  env: Record<string, string | undefined>,
): SlackSetupProblem[] {
  if (!slack?.enabled) return []
  const out: SlackSetupProblem[] = []
  for (const key of ["botToken", "appToken"] as const) {
    const ref = slack[key]
    if (!ref) {
      out.push({ severity: "fail", title: `channels.slack.${key} is not set; Slack cannot connect`, fix: `Settings › Channels › Slack: fill in the ${key === "botToken" ? "bot" : "app"} token variable.` })
      continue
    }
    const name = /^\$\{(\w+)\}$/.exec(ref)?.[1]
    if (!name) continue // a literal token: config validation already says to move it to .env
    const value = env[name]
    if (!value) {
      out.push({ severity: "fail", title: `channels.slack.${key}: ${name} is not set in the environment`, fix: `Add ${name}=${TOKEN_PREFIX[key]}… to .env, then restart the daemon.` })
    } else if (!value.startsWith(TOKEN_PREFIX[key])) {
      out.push({ severity: "fail", title: `channels.slack.${key}: ${name} does not start with ${TOKEN_PREFIX[key]}`, fix: key === "botToken" ? "Use the Bot User OAuth Token (OAuth & Permissions page)." : "Use an App-Level Token with connections:write (Basic Information page)." })
    }
  }
  if (!slack.agentBinding) {
    out.push({ severity: "warn", title: "channels.slack has no default agent; only messages that name an @agent are answered", fix: "Settings › Channels › Slack: pick a default agent." })
  } else if (!agentIds.has(slack.agentBinding)) {
    out.push({ severity: "fail", title: `channels.slack.agentBinding -> "${slack.agentBinding}": no such agent in agents.*`, fix: "Pick an existing agent in Settings › Channels › Slack." })
  }
  if (!(slack.allowFrom ?? []).some((e) => e.trim())) {
    out.push({ severity: "fail", title: "Slack is on but no one may write: every message is dropped", fix: "Settings › Channels › Slack › Who may write: add Slack user or team ids, or * for anyone." })
  }
  return out
}
