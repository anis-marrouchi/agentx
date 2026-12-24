import type { WorkVersion } from "@/precedents/work-versions"
import { formatBrief, unclearBrief } from "./brief"
import { resumeTarget, uniqueRefs, type ResumeInput } from "./target"
import { refText, type LocalBranch, type WorkReader, type WorkRecord, type WorkRef } from "./types"

// --- Builds the resume brief when work starts (#3727) ---
//
// Reads the issue the work is about, the issues the message names and the
// ones linked to it, live, in one time box. What is not back in time is
// named in the brief; a failed read never stops or fails the run.

export interface ResumeDeps {
  /** The readers that may know this project, in the order to try them. */
  readersFor: (project: string, input: ResumeInput) => Promise<WorkReader[]>
  branches: () => Promise<LocalBranch[]>
  /** The recorded versions of these work items (`owner/repo#12`), newest first. */
  versions?: (works: string[]) => WorkVersion[]
  enabled: () => boolean
  log: (msg: string) => void
  budgetMs?: number
}

/** Hand-offs and issue work run for minutes; a busy GitLab takes seconds per
 *  call, and a brief without the record that matters is worth little. */
const BUDGET_MS = 20_000
const ISSUES_MAX = 20
/** Read at the same time, so a small forge is not flooded. */
const AT_ONCE = 6
const CHATS_MAX = 500

const isMissing = (e: any) => /\b404$/.test(String(e?.message ?? e))
const why = (e: any) => String(e?.message ?? e).slice(0, 100)

export class ResumeService {
  /** What each chat was last given a brief on, so a session that goes on
   *  with the same issue is not given it again. */
  private readonly given = new Map<string, string>()

  constructor(private deps: ResumeDeps) {}

  /** The brief for a run, or undefined. `resumed`: the run goes on in a
   *  session that may have had it already. */
  async brief(input: ResumeInput, resumed: boolean): Promise<string | undefined> {
    if (!this.deps.enabled()) return undefined
    try {
      const target = resumeTarget(input)
      if (!target) return undefined
      const about = target.kind === "work" ? `${target.project}${refText(target.refs[0])}` : target.why
      const chat = `${input.agentId}|${input.channel}|${input.chatId}`
      if (resumed && this.given.get(chat) === about) return undefined
      this.remember(chat, about)
      if (target.kind === "unclear") return unclearBrief(target.why)
      return await this.read(target.project, target.refs, input)
    } catch (e: any) {
      this.deps.log(`[resume] brief skipped (${why(e)})`)
      return undefined
    }
  }

  private remember(chat: string, about: string): void {
    this.given.delete(chat)
    this.given.set(chat, about)
    if (this.given.size > CHATS_MAX) this.given.delete(this.given.keys().next().value!)
  }

  private async read(project: string, named: WorkRef[], input: ResumeInput): Promise<string> {
    const box = timeBox(this.deps.budgetMs ?? BUDGET_MS)
    let unread: string[] = []
    let records: WorkRecord[] = []
    let branches: LocalBranch[] = []
    const label = (r: WorkRef) => `${project}${refText(r)}`

    const readAll = async (refs: WorkRef[], reader: WorkReader) => {
      // In order, so what the message names is read before the linked rest.
      const queue = [...refs]
      const readNext = async (): Promise<void> => {
        const ref = queue.shift()
        if (!ref) return
        const got = await box.run(() => reader(project, ref, false))
        if ("value" in got) records.push(got.value)
        // A number in the message that is no issue here was about something else.
        else if (!isMissing(got.error)) unread.push(`${label(ref)} (${why(got.error)})`)
        return readNext()
      }
      await Promise.all(Array.from({ length: AT_ONCE }, readNext))
    }
    const readIssues = async () => {
      const readers = await this.deps.readersFor(project, input)
      // The other named issues do not wait for the first one.
      const others = readers.length ? readAll(named.slice(1), readers[0]) : undefined
      const home = await this.readHome(project, named[0], readers, box)
      await others
      if ("error" in home) return void unread.push(`${label(named[0])} (${why(home.error)})`)
      const sameForge = home.reader === readers[0]
      // The first forge does not have this project: what it said is dropped.
      if (!sameForge) [records, unread] = [[], []]
      records.push(home.record)
      const all = uniqueRefs([...named, ...home.record.links]).slice(0, ISSUES_MAX)
      await readAll(all.slice(sameForge ? named.length : 1), home.reader)
    }
    const readBranches = async () => {
      const got = await box.run(() => this.deps.branches())
      if ("value" in got) branches = got.value
      else unread.push(`local branches (${why(got.error)})`)
    }
    try {
      await Promise.all([readIssues(), readBranches()])
    } finally {
      box.close()
    }
    for (const r of records) if (r.skipped) unread.push(`${label(r.ref)} (${r.skipped})`)
    const versions = this.versionsOf([...named, ...records.map((r) => r.ref)].map(label), unread)
    return formatBrief({ project, named, records, branches, versions, unread })
  }

  private versionsOf(works: string[], unread: string[]): WorkVersion[] {
    try {
      return this.deps.versions?.([...new Set(works.map((w) => w.toLowerCase()))]) ?? []
    } catch (e) {
      unread.push(`recorded approvals (${why(e)})`)
      return []
    }
  }

  /** The first reader that has the issue also reads the others. */
  private async readHome(project: string, ref: WorkRef, readers: readonly WorkReader[], box: TimeBox): Promise<{ record: WorkRecord; reader: WorkReader } | { error: unknown }> {
    let error: unknown = new Error("no forge is set up for this project")
    for (const reader of readers) {
      const got = await box.run(() => reader(project, ref, true))
      if ("value" in got) return { record: got.value, reader }
      error = got.error
      if (!isMissing(error)) break
    }
    return { error }
  }
}

interface TimeBox {
  run<T>(start: () => Promise<T>): Promise<{ value: T } | { error: unknown }>
  close(): void
}

/** Every read shares one deadline. */
function timeBox(ms: number): TimeBox {
  let timer: ReturnType<typeof setTimeout>
  let over = false
  const tooLate = { error: new Error("not back in time") as unknown }
  const late = new Promise<{ error: unknown }>((done) => { timer = setTimeout(() => { over = true; done(tooLate) }, ms) })
  return {
    // Past the deadline nothing new is started.
    run: async (start) => over ? tooLate : Promise.race([start().then((value) => ({ value }), (error: unknown) => ({ error })), late]),
    close: () => clearTimeout(timer),
  }
}
