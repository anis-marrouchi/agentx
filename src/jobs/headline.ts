import { JOB_STATE_ASK, JOB_STATE_RULE } from "@/agents/run-state"

// --- What a job is called, and what is not a job (#2555) ---
//
// A job's text is what was asked. The daemon puts its own lines around a
// run's message (the job-state rule, a notice digest, a same-work or
// same-home note): they are not part of the ask, so they are taken off
// before the job is written. A message that is only the daemon's own
// (a hand-off's answer coming back, a wake, a job-state ask) is no job.
//
// The headline is written by whoever asks: the sender's own `headline`,
// else the subject their opener names ("About the Mac disk alert: …").
// Never the first characters of the text cut short. With no headline the
// Jobs page names the job from its kin or its text in whole words, and
// says "Untitled job from <agent>" only when it has no text (#2852).

export const HEADLINE_MAX = 80

// The markers the daemon starts its own lines with. Written out, not
// imported: the modules that own them pull in the whole hand-off and run
// machinery. test/job-headline.test.ts checks they still match.
export const MARKERS = {
  notices: "[agentx:notices",
  sameWork: "[agentx:same-work",
  sameHome: "[agentx:same-home]",
  delegationResult: "[agentx:delegation-result",
  jobWake: "[agentx:job-wake",
  jobStalled: "[Job stalled]",
  missedRun: "[MISSED RUN",
  eventWake: "[Event] A subscription of yours matched:",
} as const

/** The whole message of a run that only hands an agent its waiting
 *  notices (daemon notice sweep). It still opens a job: agents act on
 *  notices and declare real waits and blocks on that job (#3007, W4). But
 *  nobody asked for anything, so the run owes no state (#3706). */
export const NOTICES_RUN_MESSAGE = "Notices that waited for your next run are above."
/** The same run when work is held in it too (#2891): it owes a state. */
export const HELD_WORK_RUN_MESSAGE = "Work and notices that waited for your next run are above."

/** Is this the job of a run that only handed over notices? */
export function isNoticesJob(job: { text: string }): boolean {
  return job.text === NOTICES_RUN_MESSAGE
}

/** The proof on a notices job whose run stated nothing. */
export const NOTICES_ENDED_PROOF = "notices handed over; the run named nothing left to do"

/** Does the end of this job's run close it, though it stated nothing? Only
 *  while no run declared a state on it: work one said was left can stall. */
export function endsUnstated(job: { text: string; declaredAt: number | null }): boolean {
  return isNoticesJob(job) && job.declaredAt === null
}
const NOTICE_MARKER = MARKERS.notices
const SAME_WORK_MARKER = MARKERS.sameWork
const SAME_HOME_MARKER = MARKERS.sameHome

/** Messages that are the daemon's own, start to end: never a job. */
const SYSTEM_ONLY = [
  MARKERS.delegationResult, MARKERS.jobWake, MARKERS.jobStalled, JOB_STATE_ASK.slice(0, 40),
]

/** The ask without the daemon's lines around it. Empty when nothing is left. */
export function askOf(text: string): string {
  let t = String(text ?? "")
  // Everything up to the job-state rule is the daemon's preamble.
  const rule = t.lastIndexOf(JOB_STATE_RULE)
  if (rule >= 0) t = t.slice(rule + JOB_STATE_RULE.length)
  // A same-work note ends where the new message starts.
  if (t.trimStart().startsWith(SAME_WORK_MARKER)) {
    const at = t.indexOf("The new message:")
    t = at >= 0 ? t.slice(at + "The new message:".length) : ""
  }
  for (;;) {
    t = t.trimStart()
    if (t.startsWith(NOTICE_MARKER)) {
      // The digest ends at its first blank line.
      const end = t.indexOf("\n\n")
      t = end >= 0 ? t.slice(end + 2) : ""
      continue
    }
    if (t.startsWith(SAME_HOME_MARKER)) {
      const end = t.indexOf("\n")
      t = end >= 0 ? t.slice(end + 1) : ""
      continue
    }
    break
  }
  t = t.trim()
  if (SYSTEM_ONLY.some((m) => t.startsWith(m))) return ""
  return t
}

/** The job of the hand-off whose answer this message brings back
 *  (`[agentx:delegation-result task=dlg-…`), or null. */
export function handedJobOf(text: string): string | null {
  const at = String(text ?? "").indexOf(MARKERS.delegationResult)
  if (at < 0) return null
  const m = /^\s*task=(dlg-[A-Za-z0-9-]+)/.exec(text.slice(at + MARKERS.delegationResult.length))
  return m ? `job-${m[1]}` : null
}

/** Is the message only the daemon's own (no ask in it)? */
export function isSystemMessage(text: string): boolean {
  return askOf(text) === ""
}

const flat = (s: string) => s.replace(/\s+/g, " ").trim()

/** The headline the sender wrote: theirs when given, else the subject of
 *  an "About <subject>:" opener. Null when neither fits in HEADLINE_MAX. */
export function headlineOf(given: unknown, ask: string): string | null {
  if (typeof given === "string" && flat(given)) {
    const h = flat(given)
    return h.length <= HEADLINE_MAX ? h : `${h.slice(0, HEADLINE_MAX - 1).trimEnd()}…`
  }
  const m = /^about ([^:\n]{3,200}?)\s*:/i.exec(flat(ask))
  if (!m) return null
  const subject = m[1].trim().replace(/[,.;]+$/, "")
  if (subject.length > HEADLINE_MAX) return null
  return subject[0].toUpperCase() + subject.slice(1)
}

const fit = (h: string) => (h.length <= HEADLINE_MAX ? h : `${h.slice(0, HEADLINE_MAX - 1).trimEnd()}…`)

/** The headline of a job the daemon made itself (#3007, W2), from facts it
 *  has: a schedule's id (schedules have no other name), an event's type,
 *  its agent and its ref. Agent ids stay ids: the Jobs page shows each as
 *  its name. Null when the run is not one the daemon made. */
export function daemonHeadlineOf(ask: string, requester: string | null): string | null {
  const text = String(ask ?? "").trimStart()
  const schedule = requester?.startsWith("cron:") ? requester.slice("cron:".length).trim() : ""
  if (schedule) return fit(`${text.startsWith(MARKERS.missedRun) ? "Run missed schedule" : "Run schedule"} ${schedule}`)
  if (text.startsWith(MARKERS.eventWake)) {
    const m = /^Event: (\S+) \(kind [^)]*\), emitted by (\S+)(?: on \S+?)?(?:, ref (.+?))?\.$/m.exec(text)
    if (!m) return null
    return fit(`Handle ${m[1]} from ${m[2]}${m[3] ? ` (${m[3].trim()})` : ""}`)
  }
  return null
}
