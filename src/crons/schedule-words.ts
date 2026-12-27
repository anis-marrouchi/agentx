import { formatFireTime, humanizeCron } from "./schedule-ops"

// --- A schedule request in plain words (#3275) ---
//
// The owner 12-10, on Waiting on you: "Many of them just say... I don't know
// what exactly that message is about." A schedule request read as its id
// and its cron text ("New schedule "coder-470-due-1204-1200" ... (0 12 4 12 *)").
// These say what the job is for and when it runs, in words; the id, the
// cron and the whole brief stay in the item's detail.

const BRIEF_MAX = 90

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** The brief's first line, without ids: what the job is for. */
export function jobBrief(prompt: string): string {
  const flat = prompt.replace(/\s+/g, " ").trim()
  if (!flat) return ""
  // "Goal: group/project#71 (Mirage MRs never pile up; ...)": the words in brackets.
  const goal = /^Goal:\s*\S+\s*\(([^;)]{6,})/i.exec(flat)
  if (goal) return clip(goal[1].trim(), BRIEF_MAX)
  const first = flat.split(/(?<=[.!?])\s+(?=[A-Z0-9"“])/)[0] ?? flat
  // "Standing order from the owner (...): "Post about once a week ..."": the quote.
  const quote = /["“]([^"”]{12,})["”]/.exec(first)
  if (quote) return clip(quote[1].trim(), BRIEF_MAX)
  const words = first
    // Ids say nothing to the owner: request, promise and chat ids, rule numbers.
    .replace(/\b(?:req|prm|dlg|mx)[-_][\w-]{6,}\b/gi, "")
    .replace(/\((?:R\d+|goal issue)\)/gi, "")
    .replace(/^(?:One-shot|One-time)\s*:\s*/i, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+([,.;:)])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,.;:]+/, "")
    .trim()
  return clip(words.replace(/[.;:]$/, ""), BRIEF_MAX)
}

/** The goal the job serves: its `goal`, else the one its brief names. */
export function jobGoal(job: { goal?: unknown; prompt?: unknown }): string | undefined {
  if (typeof job.goal === "string" && job.goal.trim()) return job.goal.trim()
  const m = /\bgoal[:\s]+(?:issue[:\s]+)?([\w.-]+(?:\/[\w.-]+)+[#!]\d+)/i.exec(String(job.prompt ?? ""))
  return m?.[1]
}

/** What kind of job it is, in a word or two. */
export function jobCadence(job: { schedule?: unknown; runAt?: unknown }): string {
  if (typeof job.runAt === "string" && job.runAt) return "One-time check"
  const f = String(job.schedule ?? "").trim().split(/\s+/)
  if (f.length < 5) return "Job"
  const [, , dom, month, dow] = f
  if (dom !== "*" && month !== "*") return "Once a year job"
  if (dom !== "*") return "Monthly job"
  if (dow !== "*") return "Weekly job"
  return "Daily job"
}

/** When it runs, in words, without the cron text. */
export function jobWhen(job: { schedule?: unknown; runAt?: unknown; timezone?: unknown }): string {
  const tz = typeof job.timezone === "string" && job.timezone ? job.timezone : "UTC"
  const runAt = typeof job.runAt === "string" ? Date.parse(job.runAt) : NaN
  if (!Number.isNaN(runAt)) return `once, on ${formatFireTime(new Date(runAt), tz)}`
  const cron = typeof job.schedule === "string" ? job.schedule : ""
  if (!cron) return "with no time set"
  const human = humanizeCron(cron)
  // humanizeCron gives the cron back when it cannot read it: say nothing then.
  if (human === cron) return "on its own schedule"
  return human.charAt(0).toLowerCase() + human.slice(1)
}

/** A one-time job whose time is gone: it leaves the owner's list (#3275)
 *  and stays with the agent that asked, to withdraw or ask again. */
export function jobPassed(job: { runAt?: unknown }, now: number): boolean {
  const runAt = typeof job.runAt === "string" ? Date.parse(job.runAt) : NaN
  return !Number.isNaN(runAt) && runAt <= now
}
