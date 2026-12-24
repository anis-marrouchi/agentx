import { homeRefsOf, normalizeHome } from "@/a2a/home"
import { projectsNamed } from "@/requests/project"
import { type WorkRef } from "./types"

// --- Which project, and which issues of it, a piece of work is about (#3727) ---
//
// The hand-off's home decides. With no home, the one project the message
// names. Two named, or a home link that cannot be read: unclear, never a
// guess.

export interface ResumeInput {
  agentId: string
  channel: string
  chatId: string
  text: string
  home?: unknown
}

export type ResumeTarget =
  | { kind: "work"; project: string; refs: WorkRef[] }
  | { kind: "unclear"; why: string }

const HOME = /^([^:]+\/[^:]+)([#!])(\d+)$/
const ISSUE_CHAT = /^([^:]+\/[^:]+):(issue|merge_request|pull):(\d+)$/
/** "#7" or "!7" on its own: not part of a longer ref, a link or an entity. */
const BARE = /(?<![\w/.&#!-])([#!])(\d{1,7})\b(?![\w-])/g
const NAMED_MAX = 8

/** Hand-offs and issue work only: never a chat with a person. */
function homeOf(input: ResumeInput): string | null | undefined {
  if (input.channel === "a2a") return normalizeHome(input.home)
  if (input.channel !== "gitlab" && input.channel !== "github") return null
  const m = ISSUE_CHAT.exec(input.chatId)
  return m ? `${m[1]}${m[2] === "merge_request" ? "!" : "#"}${m[3]}` : null
}

function refsOf(project: string, text: string): WorkRef[] {
  const out: WorkRef[] = []
  for (const h of homeRefsOf(text)) {
    const m = HOME.exec(h)
    if (m && m[1] === project.toLowerCase()) out.push({ number: Number(m[3]), change: m[2] === "!" })
  }
  for (const m of text.matchAll(BARE)) out.push({ number: Number(m[2]), change: m[1] === "!" })
  return out
}

/** Once each, in the order they first came; a later one may add what the
 *  forge said about it. */
export function uniqueRefs(refs: readonly WorkRef[]): WorkRef[] {
  const byKey = new Map<string, WorkRef>()
  for (const r of refs) {
    const key = `${r.change}${r.number}`
    if (r.number > 0) byKey.set(key, { ...r, ...byKey.get(key) })
  }
  return [...byKey.values()]
}

/** What to read, or null when the message is not about project work. */
export function resumeTarget(input: ResumeInput): ResumeTarget | null {
  const home = homeOf(input)
  if (home === null) return null
  const at = home ? HOME.exec(home) : null
  if (home && !at) return { kind: "unclear", why: "the home of this hand-off is not an issue or merge request link AgentX can read" }
  const projects = at ? [at[1]] : projectsNamed(input.text)
  if (!projects.length) return null
  if (projects.length > 1) return { kind: "unclear", why: orList(projects) }
  const own = at ? [{ number: Number(at[3]), change: at[2] === "!" }] : []
  const refs = uniqueRefs([...own, ...refsOf(projects[0], input.text)]).slice(0, NAMED_MAX)
  return refs.length ? { kind: "work", project: projects[0], refs } : null
}

function orList(names: string[]): string {
  const shown = names.slice(0, 4)
  return `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`
}
