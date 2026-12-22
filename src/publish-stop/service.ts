import { homeRefsOf } from "@/a2a/home"
import { createCard, listCards, type CardSettings, type DecisionCard } from "@/approvals/cards"
import type { GateEvent } from "@/gates/events"
import { recordCardVersion } from "@/precedents/card-versions"
import { shortHash } from "@/precedents/version-ref"
import type { WorkVersion, WorkVersionStore } from "@/precedents/work-versions"
import { lastShown } from "@/resume/brief"
import type { WorkRecord, WorkRef } from "@/resume/types"
import type { ForgeReader, PublishChange } from "./change"
import { readPublishes, type PublishCommand } from "./command"
import { decidePublish, type PublishDecision } from "./decide"

// --- The publish stop (#3727) ---
//
// Runs before an agent's shell command. A merge or push that puts a version
// live is refused while the owner has not said yes to that version, and the
// refusal names the one card to answer. Once it is answered yes, the same
// command passes. What cannot be read passes, and is logged.

export const PUBLISH_STOP_GATE = "publish-stop"
/** The words that mark a stop the owner did not need, in the card's note. */
export const FOR_NOTHING = /\bfor nothing\b/i

const BUDGET_MS = 40_000
const NAMED_MAX = 6
const ISSUES_MAX = 12

/** A publish with the forge it goes to; `number` is unset for a push. */
export interface Located {
  change: PublishChange
  forge: ForgeReader
  number?: number
  /** Another commit that is this same version: the merged change's last one. */
  same?: string
  /** SHA-256 of its files, when there is no change to read them from. */
  files?: () => Promise<string[]>
}

/** Thrown by `locate`: it may not run as it stands, whatever is on record. */
export class NotPublishable extends Error {
  constructor(readonly ref: string, readonly why: string, readonly wayOut: string) { super(why) }
}

export interface PublishStopDeps {
  root: string
  enabled: () => boolean
  /** The deploy commands of the listed projects. */
  deploys?: () => string[]
  cardSettings: () => CardSettings
  store: () => WorkVersionStore | undefined
  /** The change behind a command; null when it does not go live, or not in
   *  a listed project. Throws when that cannot be read. */
  locate: (command: PublishCommand, agentId: string) => Promise<Located | null>
  record: (event: GateEvent) => void
  log: (msg: string) => void
  budgetMs?: number
  now?: () => number
}

interface Work { id: string; project: string; ref: WorkRef }
interface ReadWork { work: Work; record: WorkRecord }

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const errorText = (e: any) => String(e?.message ?? e).slice(0, 160)
const idOf = (project: string, n: number, change: boolean) => `${project}${change ? "!" : "#"}${n}`

export class PublishStop {
  constructor(private deps: PublishStopDeps) {}

  /** Why this command may not run, or null. Never throws. */
  async check(command: string, cwd: string, agentId: string): Promise<string | null> {
    if (!this.deps.enabled()) return null
    const { commands, unchecked } = readPublishes(command, cwd, this.deps.deploys?.())
    for (const why of unchecked) this.note(agentId, "unchecked", why)
    const refusals: string[] = []
    for (const c of commands) {
      const refusal = await this.inTime(this.checkOne(c, agentId)).catch((e) => {
        if (e instanceof NotPublishable) {
          this.note(agentId, "refused", e.why, e.ref)
          return `[agentx publish-stop] Not published: ${e.why}.\nWay out: ${e.wayOut}`
        }
        this.note(agentId, "unchecked", errorText(e))
        return null
      })
      if (refusal) refusals.push(refusal)
    }
    return refusals.length ? refusals.join("\n\n") : null
  }

  private async inTime<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout>
    const late = new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error("not read in time")), this.deps.budgetMs ?? BUDGET_MS) })
    return Promise.race([work, late]).finally(() => clearTimeout(timer))
  }

  private note(agent: string, outcome: "allow" | "refused" | "unchecked", reason: string, ref?: string): void {
    this.deps.record({ gate: PUBLISH_STOP_GATE, ruleId: PUBLISH_STOP_GATE, outcome, agent, ref, reason })
    this.deps.log(`  publish stop: ${agent} ${ref ?? ""} ${outcome}: ${reason}`)
  }

  private async checkOne(command: PublishCommand, agentId: string): Promise<string | null> {
    const at = await this.deps.locate(command, agentId)
    if (!at) return null
    const store = this.deps.store()
    if (!store) throw new Error("no database to read the approvals from")
    const { change } = at
    const ref = `${change.ref}@${shortHash(change.head)}`
    const { decision, published, works, records } = await this.decide(at, store)
    if (decision.pass) {
      this.note(agentId, decision.checked ? "allow" : "unchecked", decision.why, ref)
      return null
    }
    const card = decision.exit.kind === "card" ? this.cardFor(change, decision, published, linkFor(change, records, decision), works[0]?.id, agentId) : undefined
    this.note(agentId, "refused", decision.why, ref)
    return refusalText(change, decision, card)
  }

  private async decide(at: Located, store: WorkVersionStore) {
    const { change, forge } = at
    const named = namedWorks(change)
    const { records, linked, unread } = await this.readWorks(at, named)
    const ids = [...named.map((w) => w.id), ...(change.work ? [change.work] : [])]
    const published = new Set([change.head, ...(at.same ? [at.same] : [])])
    const { number } = at
    const files = at.files ?? (number ? () => forge.fileHashes(change, number) : undefined)
    this.takeAnswers(store, published)
    // A linked issue may be about something else: its answers count when the
    // version was shown there, else only what still waits.
    const ofLinked = ({ work, record }: ReadWork) => (lastShown({ named: [], records: [record] }).length ? store.of([work.id]) : store.waiting(work.id))
    const versions = () => merged(store.of(ids), store.withHash([...published]), linked.flatMap(ofLinked))
    let filesRead = true
    if (files && versions().some((v) => v.hash.length === 64)) {
      try {
        for (const h of await files()) published.add(h)
        this.takeAnswers(store, published)
      } catch (e) {
        filesRead = false
        unread.push(`its files (${errorText(e)})`)
      }
    }
    const asked = this.askedCards(change, published)
    const works = named.length ? named : change.work ? [{ id: change.work }] : []
    let decision = decidePublish({
      versions: versions(), published, named: named.map((w) => w.ref), records,
    })
    // A refusal stands on what was read; a pass does not, nor does a refusal
    // that may only come from files that were not compared, unless this change
    // was stopped before.
    if (unread.length && (decision.pass || (!filesRead && !asked.length))) decision = { pass: true, checked: false, why: `not read: ${unread.join(", ")}` }
    // The agent that publishes can edit the text that names the issue, so a
    // pass needs an issue in it. Once stopped, only a yes to this version
    // passes: a no, or a card that ran out, does not clear the stop (#3750).
    if (decision.pass && !decision.approved) {
      if (asked.length) decision = { pass: false, why: asked.some((c) => c.status === "pending") ? "the owner was asked about it on a card and has not answered" : "it was stopped before, and the owner has not said yes to this version", others: [], exit: { kind: "card" } }
      else if (!namesIssue(change)) decision = { pass: false, why: `no issue is named in ${textOf(change)}, so what the owner said about it cannot be looked up`, others: [], exit: { kind: "name-issue" } }
    }
    return { decision, published, works, records }
  }

  /** The stop's own cards for this version, or for this merge request,
   *  whatever became of them. */
  private askedCards(change: PublishChange, published: ReadonlySet<string>): DecisionCard[] {
    return listCards(this.deps.root).filter((c) => c.origin?.kind === "publish-stop"
      && ((c.version && published.has(c.version.hash)) || (change.work && c.origin.publish === change.ref)))
  }

  /** The issues named, the ones linked to them, and the change itself. */
  private async readWorks(at: Located, named: readonly Work[]) {
    const { change, forge } = at
    const unread: string[] = []
    const readOne = async (w: Work, withLinks: boolean): Promise<ReadWork | null> => {
      try {
        const record = await forge.record(w.project, w.ref, withLinks)
        if (record.skipped) unread.push(`${w.id} (${record.skipped})`)
        return { work: w, record }
      } catch (e) {
        unread.push(`${w.id} (${errorText(e)})`)
        return null
      }
    }
    const self = at.number ? { id: change.ref, project: change.project, ref: { number: at.number, change: change.ref.includes("!") } } : null
    const [own, ...first] = await Promise.all([self && readOne(self, false), ...named.map((w) => readOne(w, forge.linksCount && !w.ref.change))])
    const known = new Set([change.ref, ...named.map((w) => w.id)])
    const linked: Work[] = []
    for (const got of forge.linksCount ? first : []) {
      for (const ref of got?.record.links ?? []) {
        const id = idOf(got!.work.project, ref.number, ref.change)
        if (known.has(id) || known.size > ISSUES_MAX) continue
        known.add(id)
        linked.push({ id, project: got!.work.project, ref })
      }
    }
    const second = await Promise.all(linked.map((w) => readOne(w, false)))
    const records = [own, ...first, ...second].flatMap((r) => (r ? [r.record] : []))
    return { records, linked: second.flatMap((r) => r ?? []), unread }
  }

  /** A card answered a moment ago counts now, not at the next sweep. */
  private takeAnswers(store: WorkVersionStore, published: ReadonlySet<string>): void {
    for (const card of listCards(this.deps.root, "decided")) {
      if (card.version && published.has(card.version.hash)) recordCardVersion(store, card)
    }
  }

  /** A card that cannot be raised does not turn the refusal into a pass. */
  private cardFor(...args: Parameters<PublishStop["raise"]>): DecisionCard | { error: string } {
    try {
      return this.raise(...args)
    } catch (e) {
      return { error: errorText(e) }
    }
  }

  /** The card that waits for this version, or a new one. */
  private raise(change: PublishChange, decision: Refused, published: ReadonlySet<string>, link: string, work: string | undefined, agentId: string): DecisionCard | { error: string } {
    const waiting = listCards(this.deps.root, "pending").find((c) => c.version && published.has(c.version.hash))
    if (waiting) return waiting
    const made = createCard(this.deps.root, {
      title: cut(`Publish this version: ${change.title || change.ref}`, 120),
      ask: `Publish this version? It was stopped because ${toOwner(decision.why)}.`,
      recommend: "Open the links first. Yes publishes this version, no keeps it unpublished. If this stop was not needed, answer yes with the note: for nothing.",
      context: cut([`This version: ${link} (${shortHash(change.head)}, ${change.ref}).`, ...decision.others.map((o) => `The other one: ${o.link} (${o.what}).`)].join(" "), 600),
      if_silent: "discard",
      raised_by: agentId,
      version: { work, link, hash: change.head },
    }, { now: this.deps.now?.(), settings: this.deps.cardSettings(), origin: { kind: "publish-stop", publish: change.ref } })
    return made.ok ? made.card : { error: made.error }
  }
}

type Refused = Extract<PublishDecision, { pass: false }>

const merged = (...lists: WorkVersion[][]) => [...new Map(lists.flat().map((v) => [v.id, v])).values()]
  .sort((a, b) => Math.max(b.shownAt ?? 0, b.saidAt ?? 0) - Math.max(a.shownAt ?? 0, a.saidAt ?? 0))

/** The same reason, said to the owner on the card. */
const toOwner = (why: string) => why.replace("the owner was", "you were").replace("the owner has", "you have").replace("the owner", "you")

/** A pushed commit has no page yet: its issue is where the owner can look. */
const linkFor = (change: PublishChange, records: readonly WorkRecord[], decision: Refused) =>
  change.url || records.find((r) => r.url)?.url || decision.others[0]?.link || ""

const WORK_ID = /^([^\s/:]+(?:\/[^\s/:]+)+)([#!])(\d{1,7})$/
/** "#7" or "!7" on its own: not part of a longer ref or a link. */
const BARE = /(?<![\w/.&#!-])([#!])(\d{1,7})\b(?![\w-])/g
const BRANCH_NUMBER = /(?:^|\/|issue-)(\d{1,7})(?:-|$)/

/** The issues a change names; with none, the one its branch is numbered for. */
export function namedWorks(change: Pick<PublishChange, "project" | "title" | "text" | "branch" | "ref">): Work[] {
  const text = `${change.title}\n${change.text}`
  const ids = [...homeRefsOf(text), ...[...text.matchAll(BARE)].map((m) => `${change.project}${m[1]}${Number(m[2])}`)]
  if (!ids.length) {
    const number = BRANCH_NUMBER.exec(change.branch)?.[1]
    if (number) ids.push(`${change.project}#${number}`)
  }
  return [...new Set(ids)].filter((id) => id !== change.ref).flatMap((id) => {
    const m = WORK_ID.exec(id)
    return m ? [{ id, project: m[1], ref: { number: Number(m[3]), change: m[2] === "!" } }] : []
  }).slice(0, NAMED_MAX)
}

/** Does its text name an issue? The number in a branch name is only a guess. */
const namesIssue = (change: PublishChange) => namedWorks({ ...change, branch: "" }).some((w) => !w.ref.change)
const textOf = (change: PublishChange) => (change.work ? `the description of ${change.ref}` : "the commit message")

/** What the agent reads: what was stopped, both links, and the way out. */
function refusalText(change: PublishChange, d: Refused, card: DecisionCard | { error: string } | undefined): string {
  const lines = [
    `[agentx publish-stop] Not published: ${d.why}.`,
    `This version: ${change.ref}, commit ${shortHash(change.head)}${change.url ? `: ${change.url}` : ""}`,
    ...d.others.map((o) => `Other version: ${o.what}: ${o.link}`),
  ]
  if (d.exit.kind === "said-no") {
    lines.push(`Their words: "${d.exit.words}" (${d.exit.where}).`,
      "Way out: change the version as the owner says; the new one is asked on its own card. If the owner has since said yes to this same version, record their words with agentx_version and run the same command again.")
  } else if (d.exit.kind === "name-issue") {
    // A pushed commit keeps its message: a new one can name the issue.
    lines.push(change.work
      ? `Way out: write the issue this work belongs to in ${textOf(change)}, for example "For group/project#7", then run the same command again.`
      : `Way out: add a commit whose message names the issue this work belongs to, for example "For group/project#7", then run the same command again. With no file to change, use "git commit --allow-empty".`)
  } else if (card && "id" in card) {
    lines.push(`Way out: the owner is asked once, on approval card ${card.id}. When the answer is yes, run the same command again: it passes, with nothing else to do.`)
  } else {
    lines.push(`Way out: the approval card could not be raised (${card?.error}). Fix that and run the same command again, or ask the owner and record their words with agentx_version.`)
  }
  if (d.exit.kind === "card" && d.exit.differs && change.work) {
    lines.push(`To help them answer, write what differs in a comment on ${change.ref}: "agentx precedents compare <approved> <this>" lists it. The comment alone does not let it pass.`)
  }
  lines.push("Do not publish it another way.")
  return lines.join("\n")
}
