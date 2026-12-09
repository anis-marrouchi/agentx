// --- Standard event names (#2654) ---
//
// Cues, not calls: an agent that finishes something others wait for
// publishes one of these names, and the agents that follow it hear about
// it (as a notice in their next run, or a run of their own when the event
// is urgent). Any name matching EVENT_NAME_PATTERN still works; these are
// the shared words, so a subscriber and a sender agree without asking.

export interface StandardEvent {
  name: string
  /** When to send it, in one plain line. */
  when: string
}

export const STANDARD_EVENTS: readonly StandardEvent[] = [
  { name: "pr.ready", when: "a pull or merge request is ready for review (ref: its link)" },
  { name: "pr.merge_ready", when: "a pull request is Ready and its review passed on its head (sent by the daemon; ref: its link)" },
  { name: "pr.merged", when: "a pull or merge request was merged (ref: its link)" },
  { name: "deploy.done", when: "a deploy or release finished (ref: the version or run)" },
  { name: "job.done", when: "a job others wait for is done (ref: its issue or request)" },
  { name: "job.blocked", when: "a job is stuck and needs someone (ref: its issue or request)" },
  { name: "article.posted", when: "an article or post went live (ref: its link)" },
  { name: "incident.handled", when: "you fixed an incident a sensor raised (ref: its name, e.g. machine.disk_low)" },
  { name: "incident.no_fix", when: "an incident you own has no lasting fix: it shows as unhandled (ref: its name)" },
] as const

export const STANDARD_EVENT_NAMES: readonly string[] = STANDARD_EVENTS.map((e) => e.name)

/** One line listing the standard names, for tool descriptions and help. */
export function standardEventsLine(): string {
  return STANDARD_EVENTS.map((e) => `\`${e.name}\` (${e.when})`).join(", ")
}
