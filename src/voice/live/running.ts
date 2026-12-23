// --- What is running, from the daemon's own run list (#3767) ---
//
// A live talk answered "Everything is completely idle" while a review ran:
// the voice made it up. These lines come from the registry's running tasks,
// so the voice has the true answer to say.

import { runCard } from "@/admission/card"
import { withoutPaths } from "@/voice/sentences"

/** One agent of the registry's list(), as far as these lines need it. */
export interface AgentRuns {
  id: string
  name: string
  runningTasks: ReadonlyArray<{
    message: string
    messagePreview: string
    channel: string
    chatId?: string
    sender?: string
    startedAt: Date
    workflow?: { title?: string; step?: string }
  }>
}

/** Most runs named in one answer; the rest are counted. */
export const RUNS_SAID = 6

/** "less than a minute", "12 minutes", "2 hours 5 minutes". */
function howLong(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return "less than a minute"
  const n = (v: number, unit: string) => `${v} ${unit}${v === 1 ? "" : "s"}`
  const h = Math.floor(min / 60)
  return h ? n(h, "hour") + (min % 60 ? ` ${n(min % 60, "minute")}` : "") : n(min, "minute")
}

/** The runs going now, oldest first, one line each: whose it is, what it
 *  does and for how long. A talk's own spoken turns are left out. */
export function runLines(agents: readonly AgentRuns[], now = Date.now(), only?: string): string[] {
  return agents
    .filter((a) => !only || a.id === only)
    .flatMap((a) => a.runningTasks
      .filter((t) => !(t.channel === "voice" && t.chatId?.startsWith("voice:")))
      .map((t) => ({ a, t })))
    .sort((x, y) => x.t.startedAt.getTime() - y.t.startedAt.getTime())
    .map(({ a, t }) => {
      const card = runCard({ message: t.message, context: { channel: t.channel, chatId: t.chatId, sender: t.sender } }, t.messagePreview)
      const what = withoutPaths(card.headline).replace(/[.\s]+$/, "")
      return `${a.name}: ${what}, running for ${howLong(now - t.startedAt.getTime())}${t.workflow?.step ? `, now on: ${t.workflow.step}` : ""}.`
    })
}

/** The whole answer to "what is running?". */
export function runsSaid(agents: readonly AgentRuns[], now = Date.now()): string {
  const lines = runLines(agents, now)
  if (!lines.length) return "Nothing is running right now."
  const more = lines.length - RUNS_SAID
  return [
    lines.length === 1 ? "1 job is running." : `${lines.length} jobs are running.`,
    ...lines.slice(0, RUNS_SAID),
    ...(more > 0 ? [`And ${more} more.`] : []),
  ].join(" ")
}

/** Words that make it a job to do, or a question about other systems than
 *  the agents' runs: those go to the agent. */
const OTHER_MEANING = /\b(ci|pipelines?|staging|production|servers?|git(hub|lab)|websites?|why|fix|change|stop|cancel|start|open|send|create|deploy)\b/i
/** "running" ends the thought: "the agent is running the tests" is not a question. */
const RUNNING = String.raw`( (currently|still|now))? (running|in progress)(?=\s*([?.!,;]|$|(right )?now\b|currently\b|today\b|and\b|or\b|in\b|on\b|at\b))`
const WHAT_RUNS = [
  new RegExp(String.raw`\b(what|which|anything|something)('s| is| are)?( (jobs?|runs?|tasks?|agents?|work))?( is| are| you)?${RUNNING}`, "i"),
  new RegExp(String.raw`\b(agents?|jobs?|runs?|tasks?|process(es)?)( (is|are|that|which|do you have|we have))*${RUNNING}`, "i"),
]

/** A question about what the agents are running, answered from the list. */
export function asksWhatRuns(words: string): boolean {
  const w = words.trim()
  return w.split(/\s+/).length <= 30 && !OTHER_MEANING.test(w) && WHAT_RUNS.some((r) => r.test(w))
}
