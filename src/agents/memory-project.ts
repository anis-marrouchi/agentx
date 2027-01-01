import { normalizeHome } from "@/a2a/home"
import { projectOf, projectsNamed } from "@/requests/project"
import { isInjectable, trustForChannel } from "./memory-trust"
import { isMajor } from "./memory-level"
import type { MemoryFact } from "./memory-store"

// --- Which project a fact and a piece of work belong to (#3728) ---
//
// The privacy rule is the one written in docs/architecture/evidence-authority.md:
// what belongs to a project is shown only to work on that project. Another
// agent's fact therefore needs a project on both sides, and they must match.

export interface WorkInput {
  channel: string
  chatId: string
  text: string
  /** The issue or merge request a hand-off is about, when its sender named one. */
  home?: unknown
}

/** The project the work belongs to. A named home decides before any word of
 *  the message: a hand-off about one project often mentions another (#3727).
 *  A home that is a link we cannot read is unclear: null, never a guess. */
export function projectOfWork(input: WorkInput): string | null {
  const home = normalizeHome(input.home)
  const named = home && /^([^:]+\/[^:]+)[#!]\d+$/.exec(home)
  if (named) return named[1]
  return home?.includes("://") ? null : projectOf(input)
}

/** What recall is given beside the message: the project in hand, and the
 *  channel the answer goes to. */
export interface RecallCue { project?: string | null; channel?: string }

export const sameProject = (a: string | null | undefined, b: string | null | undefined): boolean =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** The project of a fact: the one its own words name, else the one the
 *  conversation was about. Words that name several give none: such a fact
 *  would carry one project's details to people working on the other. */
export function projectForFact(
  f: { content: string; source: { channel: string; chatId: string } }, work?: string | null,
): string | null {
  const named = projectsNamed(f.content)
  if (named.length > 1) return null
  if (named.length === 1) return named[0]
  return work ?? projectOf({ channel: f.source.channel.split("@")[0], chatId: f.source.chatId, text: "" })
}

/** Whether another agent's fact may be shown to this work. */
export function sharedWithProject(f: MemoryFact, project: string | null, cue: RecallCue): boolean {
  return sameProject(project, cue.project)
    // Anyone can read an answer on a public channel.
    && trustForChannel(cue.channel) !== "external"
    && isInjectable(f) && isMajor(f)
}
