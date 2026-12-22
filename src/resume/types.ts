// --- What the resume brief reads (#3727) ---

/** An issue or a merge (pull) request of one project. */
export interface WorkRef {
  number: number
  change: boolean
  /** What the forge already said about it in a list of linked issues, so its
   *  title is not asked for again. Only the reader that set it reads it. */
  seen?: unknown
}

export interface ResumeComment { at: number; by: string; text: string; url: string }

/** A merge request or pull request that belongs to an issue. */
export interface ResumeChange {
  /** `group/project!12` or `owner/repo#12`. */
  ref: string
  project: string
  title: string
  by: string
  state: "open" | "draft" | "merged" | "closed"
  /** Merge time when merged, else when it was opened. */
  at: number
  url: string
  branch?: string
}

/** One issue (or change) with what hangs on it. */
export interface WorkRecord {
  ref: WorkRef
  title: string
  url: string
  comments: ResumeComment[]
  changes: ResumeChange[]
  /** Linked issues of the same project, when they were asked for. */
  links: WorkRef[]
  /** What of it was left out, in words: part of a very long history. */
  skipped?: string
}

/** Reads one issue or change; throws when it cannot be read. `withLinks`:
 *  also list the issues linked to it. */
export type WorkReader = (project: string, ref: WorkRef, withLinks: boolean) => Promise<WorkRecord>

/** A branch on a checkout of this computer: its name and date, nothing else
 *  of it is read. `project` is the repository the checkout belongs to. */
export interface LocalBranch { project: string; name: string; at: number }

export const refText = (r: WorkRef) => `${r.change ? "!" : "#"}${r.number}`
