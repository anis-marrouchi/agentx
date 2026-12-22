import { shortHash } from "@/precedents/version-ref"
import type { WorkVersion } from "@/precedents/work-versions"
import { answerTo, day, lastShown, quote, SHOWN } from "@/resume/brief"
import type { WorkRecord, WorkRef } from "@/resume/types"

// --- May this version go live? (#3727) ---
//
// Pure: what is on record goes in, the answer comes out. A yes counts for
// the exact version it was given to. With no version on record, the comments
// are read: they can stop a publish ("shown, no answer"), never approve one.

export interface PublishFacts {
  /** The versions on record for the work being published, newest first. */
  versions: readonly WorkVersion[]
  /** Hashes of what is being published: its commit, and its changed files. */
  published: ReadonlySet<string>
  /** The commit being published. */
  head: string
  /** The issues named by the change, and those linked to them. */
  named: readonly WorkRef[]
  /** What was read of them, comments included. */
  records: readonly WorkRecord[]
  /** The description and the comments of the change itself. */
  written: readonly string[]
}

/** The other version the owner has to choose against. */
export interface OtherVersion { what: string; link: string }

export type PublishDecision =
  | { pass: true; checked: boolean; why: string }
  | { pass: false; why: string; others: OtherVersion[]; exit: Exit }

/** How the refusal ends: the owner answers a card, or already answered no.
 *  `differences`: writing them on the change also lets it pass. */
export type Exit = { kind: "card"; differences?: string } | { kind: "said-no"; words: string; where: string }

const pass = (why: string, checked = true): PublishDecision => ({ pass: true, checked, why })
const saidAt = (v: WorkVersion) => v.saidAt ?? 0
const newest = (list: readonly WorkVersion[]) => list.reduce<WorkVersion | undefined>((a, v) => (!a || saidAt(v) > saidAt(a) ? v : a), undefined)
const labelOf = (v: WorkVersion) => `${v.work} version ${shortHash(v.hash)}`

export function decidePublish(f: PublishFacts): PublishDecision {
  if (!f.versions.length) return fromComments(f)
  const mine = f.versions.filter((v) => f.published.has(v.hash))
  const answer = newest(mine.filter((v) => v.state !== "shown"))
  if (answer?.state === "approved") return pass(`the owner approved this version on ${day(saidAt(answer))} (${answer.saidWhere})`)
  if (answer) {
    return {
      pass: false, why: `the owner said no to this version on ${day(saidAt(answer))}`, others: [],
      exit: { kind: "said-no", words: answer.words ?? "", where: answer.saidWhere ?? "" },
    }
  }
  return waiting(f, mine) ?? differs(f) ?? {
    pass: false, why: "the owner has not said yes to any version of this work", exit: { kind: "card" },
    others: f.versions.slice(0, 2).map((v) => ({ what: `${labelOf(v)}, refused ${day(saidAt(v))}`, link: v.link })),
  }
}

/** A version of the same work shown after the last answer still waits. */
function waiting(f: PublishFacts, mine: readonly WorkVersion[]): PublishDecision | null {
  const lastAnswer = (work: string) => Math.max(0, ...f.versions.filter((v) => v.work === work).map(saidAt))
  const open = f.versions.filter((v) => v.state === "shown" && (v.shownAt ?? 0) > lastAnswer(v.work))
  if (!open.length) return null
  const others = open.filter((v) => !mine.includes(v)).slice(0, 2)
  return {
    pass: false, exit: { kind: "card" },
    why: others.length ? "the owner was shown another version and has not answered" : "the owner was shown this version and has not answered",
    others: others.map((v) => ({ what: `${labelOf(v)}, shown ${day(v.shownAt ?? 0)}, no answer`, link: v.link })),
  }
}

/** Another version has the yes. Passes once the change says how it differs. */
function differs(f: PublishFacts): PublishDecision | null {
  const yes = newest(f.versions.filter((v) => v.state === "approved"))
  if (!yes) return null
  if (f.written.some((text) => writesDifferences(text, yes.hash, f.head))) return pass(`the differences from the approved version ${shortHash(yes.hash)} are written on the change`)
  return {
    pass: false, why: "this is not the version the owner approved",
    others: [{ what: `${labelOf(yes)}, approved ${day(saidAt(yes))}`, link: yes.link }],
    exit: { kind: "card", differences: `Differences from ${shortHash(yes.hash)} in ${shortHash(f.head)}:` },
  }
}

/** One text that names both versions and says what differs. Naming the
 *  published one too keeps an old note from covering a later change. */
const writesDifferences = (text: string, approved: string, head: string) =>
  /\bdiffer(?:s|ent|ences?)\b/i.test(text) && text.includes(shortHash(approved)) && text.includes(shortHash(head))

function fromComments(f: PublishFacts): PublishDecision {
  const shown = lastShown(f)
  if (!shown.length) return pass("nothing on record was shown to the owner")
  const open = shown.filter((s) => !answerTo(s, f.records))
  if (!open.length) return pass("the owner's answer is only in a comment, not on record", false)
  return {
    pass: false, why: "the owner was shown a version and no answer is recorded", exit: { kind: "card" },
    others: open.map((s) => ({ what: `shown ${day(s.comment.at)}, no answer: ${quote(s.comment.text, SHOWN)}`, link: s.comment.url })),
  }
}
