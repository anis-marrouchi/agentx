// --- The shell's Waiting on you, as data (#2226 S5) ---
//
// What waits on the owner: the owner's one list (src/desk/owner-list.ts),
// the same list the old Hub's Needs you, the phone's Desk and the digest
// count. Read from `GET /api/admin/approvals`, whose `desk` is that list in
// the Desk's card shape (DeskCard in src/desk/board.ts). Nothing new on the
// server: answers go through the same call as the feed's cards
// (POST /api/admin/wall/decide), from the opened item or the wizard
// (#2499 part 2, NeedsWizard.tsx).
//
// Plain data and pure functions, so the tests check them without a browser.

import { until } from "./feed/model"
import { buildHash } from "./router"

export const WAITING_URL = "/api/admin/approvals"
/** Where an answer is sent (wall-actions.ts → approvals-panel.ts). */
export const DECIDE_URL = "/api/admin/wall/decide"

/** The part of a Desk card the shell draws (DeskCard in desk/board.ts). */
export interface WaitingItem {
  key: string
  kind: string
  title: string
  ask?: string
  facts?: string
  need?: string
  said?: string
  recommend?: string
  agent?: string
  nodeName?: string
  yes?: string
  no?: string
  choices?: string[]
  /** Content drafts: the hash of the post shown, sent as `seen` with a yes. */
  textHash?: string
  expires?: string
  ifSilent?: string
  askedAt?: string
  /** The issue, project or link it is about (#3275): items on one home are one topic. */
  home?: string
  /** What the owner can do with it (DeskCard.can): a request whose agent
   *  asked a question is answered in words, not picked up again. */
  can?: { answer?: boolean; reply?: boolean }
}

export interface WaitingReply {
  desk?: { count?: number; later?: number; toAgents?: number; oldest?: string; items?: WaitingItem[]; errors?: string[] }
  /** Today's decision-helper plans, in shadow (helper-plans.ts, #2499 part 4). */
  helper?: unknown
}

export interface WaitingList {
  items: WaitingItem[]
  later: number
  errors: string[]
  /** One-time schedules whose time passed, left with their agents (#3275). */
  toAgents?: number
}

const time = (s?: string) => (s ? Date.parse(s) || 0 : 0)

/** The list of a reply, oldest ask first (the one waiting longest on top);
 *  items without a key are dropped. */
export function waitingList(reply: WaitingReply | null | undefined): WaitingList {
  const d = reply?.desk
  const items = (Array.isArray(d?.items) ? d!.items : []).filter((i) => i && i.key)
  items.sort((a, b) => (time(a.askedAt) || Number.MAX_SAFE_INTEGER) - (time(b.askedAt) || Number.MAX_SAFE_INTEGER))
  const toAgents = Number(d?.toAgents) || 0
  return { items, later: Number(d?.later) || 0, errors: Array.isArray(d?.errors) ? d!.errors.filter(Boolean) : [], ...(toAgents ? { toAgents } : {}) }
}

/** Waiting on you's number: the Desk items of a reply, undefined while it
 *  loads. The menu's Waiting on you item and its Needs you heading both
 *  show this one number (#2101 R3). */
export function waitingCount(reply: WaitingReply | null | undefined): number | undefined {
  return reply ? waitingList(reply).items.length : undefined
}

const KIND_WORD: Record<string, string> = {
  card: "Decision", request: "Request", schedule: "Schedule", memory: "Memory", wiki: "Wiki", fact: "Fact", question: "Question",
  whatsapp: "WhatsApp", email: "Email", agent: "Agent", content: "Content", ci: "CI",
}

/** The item's kind in a word ("card" is a decision an agent asked for). */
export function waitingKind(kind: string): string {
  return KIND_WORD[kind] ?? (kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : "Item")
}

/** Where an item opens in the shell. */
export const waitingHref = (key?: string) => buildHash({ page: "home", pane: "waiting", open: key })

/** An item by its key or by the id after the key's kind (`req-…` for
 *  `request:req-…`), as `/hub#page=requests&id=<id>` names it (#3092). */
export function waitingFind(items: readonly WaitingItem[], id: string | null | undefined): WaitingItem | undefined {
  if (!id) return undefined
  return items.find((i) => i.key === id) ?? items.find((i) => i.key.slice(i.key.indexOf(":") + 1) === id)
}

/** `/hub#page=requests&id=<id>` opens that one item in Waiting on you
 *  (#3092); null for any other address, or where the shell is not drawn. */
export function requestLinkHash(hash: string, pages: readonly string[]): string | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""))
  if (q.get("page") !== "requests" || !pages.includes("home")) return null
  return waitingHref(q.get("id") || undefined)
}

/** A request its agent closed as superseded, which the check handed to the
 *  owner with one question (requests/owner-check.ts supersededAsk). */
export function waitingSuperseded(item: Pick<WaitingItem, "kind" | "ask">): boolean {
  return item.kind === "request" && /^Closed as superseded by /.test(item.ask ?? "")
}

export const SUPERSEDED = "superseded"
/** The chip an item counts under: its kind, or "superseded". */
export const waitingChipOf = (item: WaitingItem): string => (waitingSuperseded(item) ? SUPERSEDED : item.kind)

export interface WaitingChip { id: string; label: string; n: number }

/** All, then one chip per kind in the list (most first), and the requests
 *  closed as superseded last, under their own question. */
export function waitingChips(items: readonly WaitingItem[]): WaitingChip[] {
  const n = new Map<string, number>()
  for (const i of items) n.set(waitingChipOf(i), (n.get(waitingChipOf(i)) ?? 0) + 1)
  const kinds = [...n.keys()].filter((k) => k !== SUPERSEDED).sort((a, b) => n.get(b)! - n.get(a)! || a.localeCompare(b))
  return [
    { id: "", label: "All", n: items.length },
    ...kinds.map((k) => ({ id: k, label: waitingKind(k), n: n.get(k)! })),
    ...(n.has(SUPERSEDED) ? [{ id: SUPERSEDED, label: "Closed as superseded – Agree?", n: n.get(SUPERSEDED)! }] : []),
  ]
}

/** The items under a chip whose words hold the search, in any case: title,
 *  question, need, facts, what was said, the agent's id and name, the key. */
export function waitingFilter(items: readonly WaitingItem[], chip: string, search: string, nameOf: (id: string) => string = (id) => id): WaitingItem[] {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((i) => {
    if (chip && waitingChipOf(i) !== chip) return false
    if (!words.length) return true
    const hay = [i.title, i.ask, i.need, i.facts, i.said, i.agent, i.agent ? nameOf(i.agent) : "", i.key].join(" ").toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}

/** Agree with a close as superseded: the owner closes the request, as its
 *  "Yes: close it" says. Not the decide call, which only answers a request
 *  that needs attention (approvals/inbox.ts). */
export function agreeCall(item: Pick<WaitingItem, "key">): { path: string; body: { id: string; action: "drop"; reason: string } } {
  return { path: "/api/admin/wall/request/close", body: { id: item.key.slice("request:".length), action: "drop", reason: "The owner agreed it was superseded." } }
}

/** A request's id, so its task opens in Tasks; null for any other kind. */
export function waitingTaskId(item: Pick<WaitingItem, "key" | "kind">): string | null {
  return item.key.startsWith("request:") ? item.key.slice("request:".length) || null : null
}

const DAY = 86_400_000

/** When it must be answered, relative and local (#2557 W6, W8): "in 3 h",
 *  "in 20 min", "expired"; "" without an expiry. The full stamp goes in a
 *  tooltip. The same words as the feed's card line (feed/model.ts until). */
export function answerByWord(item: Pick<WaitingItem, "expires">, now = Date.now()): string {
  const t = time(item.expires)
  if (!t) return ""
  return t <= now ? "expired" : until(t, now)
}

/** Answer by soon: expires within a day (after that its default applies). */
export function waitingSoon(item: Pick<WaitingItem, "expires">, now = Date.now()): boolean {
  const t = time(item.expires)
  return t > 0 && t - now < DAY
}

/** The row's badge: "Answer in 3 h" when it expires within a day, and
 *  "Answer expired" once the time has passed, never "Answer today" (#2976);
 *  "" with no badge. */
export function answerBadge(item: Pick<WaitingItem, "expires">, now = Date.now()): string {
  const by = answerByWord(item, now)
  return waitingSoon(item, now) && by ? "Answer " + by : ""
}

// --- Going through them, one at a time (#2499 part 2) ---

/** A deploy waits on the owner: first in the wizard (the owner 11-28, "client
 *  deploys first"). The Desk card has no client or deploy field, so it is
 *  the word in what is asked. */
export function waitingDeploy(item: Pick<WaitingItem, "title" | "ask">): boolean {
  return /\bdeploy/i.test(`${item.title} ${item.ask ?? ""}`)
}

/** Most urgent first: deploys, then the soonest to expire, then the oldest. */
export function byUrgent(a: WaitingItem, b: WaitingItem): number {
  const d = Number(waitingDeploy(b)) - Number(waitingDeploy(a))
  if (d) return d
  const ea = time(a.expires) || Number.MAX_SAFE_INTEGER
  const eb = time(b.expires) || Number.MAX_SAFE_INTEGER
  if (ea !== eb) return ea - eb
  return (time(a.askedAt) || Number.MAX_SAFE_INTEGER) - (time(b.askedAt) || Number.MAX_SAFE_INTEGER)
}

/** A request its agent stopped before it was done ("Not finished"), not
 *  a request whose agent asked the owner a question (#3275), nor one closed
 *  as superseded (#3092). */
export const notFinished = (i: Pick<WaitingItem, "kind" | "ask" | "can">) => i.kind === "request" && i.can?.answer !== false && !waitingSuperseded(i)

/** One step of the wizard: one item (with the copies its answer also
 *  goes to, #3275), or every "Not finished" request at once. */
export type WizardStep =
  | { kind: "one"; item: WaitingItem; copies?: WaitingItem[]; topic?: string }
  | { kind: "requests"; items: WaitingItem[] }

/** The steps: one per decision, copies folded in, a topic's decisions
 *  one after another, the most urgent topic first (#3275). Two or more
 *  requests are one step, last: restart all, close all, or one by one. */
export function wizardSteps(items: WaitingItem[], own: OwnWords = NO_WORDS): WizardStep[] {
  const requests = items.filter(notFinished)
  const rest = (requests.length > 1 ? items.filter((i) => !notFinished(i)) : items).slice().sort(byUrgent)
  const steps: WizardStep[] = waitingTopics(collapseSame(rest), own).flatMap((t) => t.entries.map((e): WizardStep => ({
    kind: "one", item: e.item,
    ...(e.copies.length ? { copies: e.copies } : {}),
    ...(t.entries.length > 1 ? { topic: t.label } : {}),
  })))
  if (requests.length > 1) steps.push({ kind: "requests", items: requests.slice().sort(byUrgent) })
  return steps
}

/** "One by one": the requests step at `at` becomes one step per request. */
export function oneByOne(steps: WizardStep[], at: number): WizardStep[] {
  const s = steps[at]
  if (!s || s.kind !== "requests") return steps
  return [...steps.slice(0, at), ...s.items.map((item): WizardStep => ({ kind: "one", item })), ...steps.slice(at + 1)]
}

/** A step answered somewhere else since the wizard opened, so it is passed
 *  over: its one item is no longer waiting, or none of its requests are.
 *  `live` null (not read yet): nothing is gone. */
export function stepGone(step: WizardStep | undefined, live: ReadonlySet<string> | null): boolean {
  if (!step || live === null) return false
  return step.kind === "one" ? !live.has(step.item.key) : !step.items.some((i) => live.has(i.key))
}

export type WizardAction = "yes" | "no" | "later"

/** What is sent for an answer (approvals-panel.ts: yes | no | later, with
 *  the 1-based choice when the card offers choices). A yes carries the
 *  shown draft's hash as `seen`: the server refuses to publish a draft
 *  that changed since (drafts.ts), as the old Hub does. */
export function decideBody(
  key: string, action: WizardAction, choice: number | null = null, seen?: string,
): { key: string; action: WizardAction; choice?: number; seen?: string } {
  return {
    key, action,
    ...(action === "yes" && choice !== null ? { choice: choice + 1 } : {}),
    ...(action === "yes" && seen ? { seen } : {}),
  }
}

/** An answer in words, as the summary says it. */
export function answerWords(item: Pick<WaitingItem, "kind" | "choices">, action: WizardAction, choice: number | null = null): string {
  if (action === "later") return "Later"
  if (item.kind === "request") return action === "yes" ? "Pick it up again" : "Close it"
  if (action === "yes" && choice !== null && item.choices?.[choice]) return item.choices[choice]
  return action === "yes" ? "Yes" : "No"
}

/** Kinds whose yes sends or publishes outside: one more tap to confirm. */
export function sendsOutside(kind: string): boolean {
  return kind === "whatsapp" || kind === "email" || kind === "content"
}

/** One answer given in the wizard, sent or not. */
export interface SentAnswer { key: string; title: string; agent?: string; words: string; error?: string }

/** The end summary: what went to whom, by agent in the order first
 *  answered, and what could not be sent. */
export function sentSummary(sent: SentAnswer[]): { byAgent: { agent: string; answers: SentAnswer[] }[]; failed: SentAnswer[] } {
  const byAgent: { agent: string; answers: SentAnswer[] }[] = []
  for (const s of sent) {
    if (s.error) continue
    const agent = s.agent || ""
    let g = byAgent.find((x) => x.agent === agent)
    if (!g) byAgent.push(g = { agent, answers: [] })
    g.answers.push(s)
  }
  return { byAgent, failed: sent.filter((s) => s.error) }
}

// --- One topic, one answer: grouped, duplicates once (#3275) ---
//
// The owner 12-10: "I probably think many of them are the same requests." Items
// asked twice show once, with a count, and one answer goes to every copy.
// Items on one topic (the same home issue or project, or a name two titles
// share, such as "Mirage") sit under one header; each decision in it keeps
// its own answer. The "Not finished" requests are one block that says what
// they are: how many per agent, why they stopped, how old.

/** One row: an item and the copies asked again, oldest first. */
export interface WaitingEntry { item: WaitingItem; copies: WaitingItem[] }

const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, " ").trim()

/** Two items are the same when they are the same kind from the same agent
 *  and say the same thing: the same title, or the same home with the same
 *  question. Two agents asking the same title are two rows: one answer must
 *  not reach an agent that did not ask (#3275 PR 3). A request closed as
 *  superseded is never the same as one still to do: agreeing with the first
 *  must not close the second (#3092). */
function sameKey(i: WaitingItem): string {
  return `${waitingChipOf(i)}|${i.agent ?? ""}|${flat(i.title)}`
}

/** The items, each asked once: copies fold into the first (oldest) one. */
export function collapseSame(items: WaitingItem[]): WaitingEntry[] {
  const out: WaitingEntry[] = []
  const at = new Map<string, WaitingEntry>()
  for (const i of items) {
    const keys = [sameKey(i), ...(i.home && i.ask ? [`${waitingChipOf(i)}|${i.agent ?? ""}|${i.home}|${flat(i.ask)}`] : [])]
    const hit = keys.map((k) => at.get(k)).find(Boolean)
    if (hit) { hit.copies.push(i); for (const k of keys) at.set(k, hit); continue }
    const e: WaitingEntry = { item: i, copies: [] }
    out.push(e)
    for (const k of keys) at.set(k, e)
  }
  return out
}

/** Every key an entry answers. */
export const entryKeys = (e: WaitingEntry) => [e.item.key, ...e.copies.map((c) => c.key)]

/** Words that name no topic in any team: how titles start, channels,
 *  kinds, and common words a title may capitalise. A team's own names
 *  (people, agents, roles, company) come from its config as `own`
 *  (src/daemon/own-words.ts). */
const NOT_A_TOPIC = new Set(("new close delete stop run runs daily weekly monthly once one time job jobs check the this that these three two " +
  "may let your you yes no agent agents request requests hub mac desk waiting " +
  "whatsapp email github gitlab telegram ci pr mr prs mrs promise schedule decision draft offer offers review fix test " +
  "live ready done proof docs owner report plan files voice chat screen app studio budget price demo data list page panel card " +
  "item items issue issues note notes notice notices part step server box account accounts " +
  // Titles often start with what to do: a verb is not a topic.
  "keep publish send move change pick approve add merge deploy remove set turn use start rename reply answer confirm allow give " +
  "spend raise ask make update create open drop restart resume pause enable disable post write call book pay buy sign share mark " +
  "what why when who how is are was will should can").split(" "))

/** A team's own names, lower case: no topic either. */
export type OwnWords = ReadonlySet<string>
const NO_WORDS: OwnWords = new Set()
const noTopic = (w: string, own: OwnWords) => NOT_A_TOPIC.has(w.toLowerCase()) || own.has(w.toLowerCase())

/** A home as a topic: the issue ("group/project#12" or its web link), and
 *  the project's name unless it is the group's own catch-all repo. */
export function homeTopic(home?: string, own: OwnWords = NO_WORDS): { issue?: string; project?: string } {
  if (!home) return {}
  const h = home.trim()
  const web = /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:issues|merge_requests|pull)\/(\d+)/.exec(h)
  const ref = web ? `${web[1]}#${web[2]}` : /^[\w.-]+(?:\/[\w.-]+)+[#!]\d+$/.test(h) ? h.replace("!", "#") : ""
  const path = (ref ? ref.split("#")[0] : /^[\w.-]+(?:\/[\w.-]+)*$/.test(h) ? h : "").split("/")
  const name = path[path.length - 1] ?? ""
  const project = name && !(path.length > 1 && path[path.length - 2] === name) && !noTopic(name, own) ? name : undefined
  return { ...(ref ? { issue: ref.toLowerCase() } : {}), ...(project ? { project } : {}) }
}

/** The names in a title that could be a topic: a name in capitals
 *  ("ZATCA"), a capitalised word past the first ("... one Mirage
 *  capture"), or the one word before a colon ("Hackathonat: ..."). A
 *  title's first word alone is how it starts, not a name. */
export function topicWords(title: string, own: OwnWords = NO_WORDS): string[] {
  const t = title.replace(/^(?:#\d+\s+)+/, "")
  const out: string[] = []
  const lead = /^([\p{L}\p{N}-]{3,}):\s/u.exec(t)?.[1]
  if (lead) out.push(lead)
  for (const m of t.matchAll(/\b[\p{Lu}][\p{L}\p{N}-]{2,}\b/gu)) {
    const w = m[0]
    if (m.index! > 0 || /^[\p{Lu}\p{N}]+$/u.test(w)) out.push(w)
  }
  return [...new Set(out.filter((w) => !noTopic(w, own)))]
}

/** One topic: its name and its entries, most urgent first. */
export interface WaitingTopic { key: string; label: string; entries: WaitingEntry[] }

/** An agent telling the owner something, with nothing for the owner to do. */
const justSoYouKnow = (i: WaitingItem) => /^nothing\b/i.test(i.need ?? "")

/** The entries by topic (#3275). Each entry has one topic, so one common
 *  word cannot chain unrelated items together: the home issue it shares
 *  with another entry, else the name it shares with the most others, else
 *  none. What needs nothing from the owner is one topic of its own.
 *  Topics with two or more entries first, most urgent first. */
export function waitingTopics(entries: WaitingEntry[], own: OwnWords = NO_WORDS): WaitingTopic[] {
  const issues = entries.map((e) => homeTopic(e.item.home, own).issue)
  // A title's first word counts when another title shows it is a name
  // ("Mirage capture runner ..." beside "... one Mirage capture").
  const names = new Set(entries.flatMap((e) => topicWords(e.item.title, own).map((w) => w.toLowerCase())))
  const words = entries.map((e) => {
    const t = homeTopic(e.item.home, own)
    const first = /^[\p{L}\p{N}-]{3,}/u.exec(e.item.title)?.[0]?.toLowerCase()
    return [...new Set([
      ...(t.project ? [t.project] : []), ...topicWords(e.item.title, own), ...(first && names.has(first) ? [first] : []),
    ].map((w) => w.toLowerCase()))]
  })
  const tally = (xs: (string | undefined)[]) => xs.reduce((m, x) => (x ? m.set(x, (m.get(x) ?? 0) + 1) : m), new Map<string, number>())
  const issueCount = tally(issues)
  const wordCount = tally(words.flat())
  // How a word is written where it first shows, for the header.
  const written = new Map<string, string>()
  for (const e of entries) for (const w of [homeTopic(e.item.home, own).project ?? "", ...topicWords(e.item.title, own)]) if (w && !written.has(w.toLowerCase())) written.set(w.toLowerCase(), w)
  const groups = new Map<string, { label: string; entries: WaitingEntry[] }>()
  entries.forEach((e, n) => {
    const issue = issues[n]
    const word = words[n].filter((w) => (wordCount.get(w) ?? 0) > 1).sort((a, b) => (wordCount.get(b) ?? 0) - (wordCount.get(a) ?? 0))[0]
    const [key, label] = justSoYouKnow(e.item) ? ["fyi", "Just so you know"]
      : word ? [`word:${word}`, written.get(word) ?? word]
      : issue && (issueCount.get(issue) ?? 0) > 1 ? [`issue:${issue}`, homeTopic(e.item.home, own).project ?? issue]
      : [`one:${e.item.key}`, ""]
    const g = groups.get(key) ?? { label, entries: [] }
    g.entries.push(e)
    groups.set(key, g)
  })
  const topics: WaitingTopic[] = [...groups.values()].map((g) => {
    const sorted = g.entries.slice().sort((a, b) => byUrgent(a.item, b.item))
    const first = sorted[0].item
    // An item alone: how its title starts ("Hackathonat: ..."), else its title.
    const label = sorted.length > 1 || g.label === "Just so you know" ? g.label : /^([^:]{2,30}):\s/.exec(first.title)?.[1] || first.title
    return { key: first.key, label, entries: sorted }
  })
  return topics.sort((a, b) => Number(b.entries.length > 1) - Number(a.entries.length > 1) || byUrgent(a.entries[0].item, b.entries[0].item))
}

/** What "need you" means, in the words every page that counts it uses (#999). */
export const NEED_YOU_WORDS = "Need you: an agent asked you to decide, approve or answer, and is waiting for it."

/** What each count says it counts, so no number stands alone (#999). */
export const COUNT_WORDS = {
  needs: "Need you: what is on Waiting on you. Each is an agent's question to you.",
  unread: "Unread: agents that finished a run you have not opened yet.",
  working: "Working: agents running something now.",
}

/** The first `n` things to look at, most urgent first: items an agent still
 *  needs an answer to. Copies fold into one; "Not finished" requests and
 *  items closed as superseded are bulk work, not first decisions (#999). */
export function startHere(items: WaitingItem[], n = 3): WaitingEntry[] {
  const first = items.filter((i) => !notFinished(i) && !waitingSuperseded(i)).sort(byUrgent)
  return collapseSame(first).slice(0, n)
}

/** "13 items, 4 topics": the header's count. Copies are not counted twice. */
export function topicCount(topics: WaitingTopic[], requests: number): string {
  const items = topics.reduce((n, t) => n + t.entries.length, 0) + (requests ? 1 : 0)
  const groups = topics.length + (requests ? 1 : 0)
  return `${items} ${items === 1 ? "item" : "items"}, ${groups} ${groups === 1 ? "topic" : "topics"}`
}

/** Why a request stopped, in a few words, from what its check wrote. */
export function stopReason(item: Pick<WaitingItem, "facts" | "ask">): string {
  const t = `${item.facts ?? ""} ${item.ask ?? ""}`
  // Said first: what follows quotes the owner's words, which may say anything.
  if (/closed without doing/i.test(t)) return "Closed without doing it"
  if (/cut off by a restart/i.test(t)) return "Cut off by a restart"
  if (/past its due time/i.test(t)) return "Past its due time"
  if (/no activity/i.test(t)) return "No activity"
  if (/cancell?ed by operator/i.test(t)) return "Stopped by hand"
  if (/usage limit|quota|plan at \d+%|not supported|upgrade/i.test(t)) return "Account limit hit"
  if (/could not hand it back|not started/i.test(t)) return "Could not be handed back"
  if (/due time/i.test(t)) return "No due time on record"
  if (/failed/i.test(t)) return "Its run failed"
  if (/^step \d+/i.test(item.facts ?? "")) return "A plan step stalled"
  return "Reason not on record"
}

export interface RequestsSummary {
  count: number
  /** Most first. */
  byAgent: { agent: string; count: number; entries: WaitingEntry[] }[]
  byReason: { reason: string; count: number }[]
  /** Days since the oldest was asked, and how many are older than a week. */
  oldestDays: number
  overWeek: number
}

/** What the "Not finished" requests are: per agent, why, how old. Copies
 *  are one row each per agent, with their count. */
export function requestsSummary(items: WaitingItem[], now = Date.now()): RequestsSummary {
  const tally = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1)
  const agents = new Map<string, WaitingItem[]>()
  const reasons = new Map<string, number>()
  let oldest = now
  let overWeek = 0
  for (const i of items) {
    const a = i.agent || ""
    agents.set(a, [...(agents.get(a) ?? []), i])
    tally(reasons, stopReason(i))
    const t = time(i.askedAt)
    if (t) { oldest = Math.min(oldest, t); if (now - t > 7 * DAY) overWeek++ }
  }
  return {
    count: items.length,
    byAgent: [...agents.entries()].map(([agent, is]) => ({ agent, count: is.length, entries: collapseSame(is.slice().sort(byUrgent)) }))
      .sort((a, b) => b.count - a.count),
    byReason: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    oldestDays: Math.floor((now - oldest) / DAY),
    overWeek,
  }
}

/** Why an item waits on the owner and the one thing to do, by kind. */
export function waitingWhy(item: Pick<WaitingItem, "kind" | "agent" | "ask">): string {
  const who = item.agent || "An agent"
  if (waitingSuperseded(item)) return `${who} closed it because newer work replaced it. Agree closes it for good; to disagree, reply on its task.`
  switch (item.kind) {
    case "schedule": return `${who} may not start a job on a timer without your yes. Yes starts it, no drops the request.`
    case "request": return `${who} stopped before it was done. Pick it up again sends it back; close it ends it. Nothing closes by itself.`
    case "whatsapp": case "email": case "content": return `It goes out in your name. Yes sends it as written, no keeps it.`
    case "card": return `${who} cannot go on without your answer.`
    default: return `${who} asked you to approve this.`
  }
}
