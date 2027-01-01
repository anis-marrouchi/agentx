// --- Labels on work, set by plain matching (#3342) ---
//
// Every job, request and promise gets a few labels when it arrives: its
// project, kind, area, size, who asked and through which channel. They
// come from what is already on the row (the repo, the issue's labels, the
// words of the ask), read by the rules below. No model. A label that
// cannot be read is left out, never guessed.
//
// The estimate (label-estimates.ts) then looks for finished work of the
// same agent with the same labels.

export const FACETS = ["project", "kind", "area", "size", "requester", "channel"] as const
export type Facet = (typeof FACETS)[number]
export type Labels = Partial<Record<Facet, string>>

export const KINDS = ["coding", "review", "content", "ops", "research"] as const
export type Kind = (typeof KINDS)[number]
export const SIZES = ["small", "medium", "large"] as const
export type Size = (typeof SIZES)[number]

/** Facets dropped first when there is too little history, least telling
 *  first, until the nightly learning has measured an order. `kind` is not
 *  here: it goes last, just before the agent alone. */
export const DEFAULT_DROP_ORDER: readonly Facet[] = ["channel", "requester", "area", "project", "size"]

/** How much of an ask is read for words. */
const ASK_CHARS = 600

const WORK_KIND: Record<string, Kind> = {
  code: "coding", coding: "coding", testing: "coding", test: "coding", design: "coding", fix: "coding",
  review: "review", verify: "review", qa: "review",
  writing: "content", content: "content", video: "content", reply: "content", translation: "content",
  ops: "ops", deploy: "ops", research: "research",
}

const ISSUE_LABEL_KIND: Record<string, Kind> = {
  bug: "coding", ux: "coding", ui: "coding", perf: "coding", security: "coding", enhancement: "coding",
  copy: "content", documentation: "content", docs: "content", research: "research", ops: "ops",
}

const KIND_WORDS: Record<Kind, RegExp> = {
  review: /\b(re-?reviews?|review(ed|ing|er)?|verdict|approve the (pr|mr)|sign[- ]?off)\b/gi,
  research: /\b(research|investigate|compare|find out|look up|analy[sz]e|root cause)\b/gi,
  content: /\b(write a post|blog|article|caption|newsletter|carousel|reel|video|script|translate|copywriting|slides?|publish)\b/gi,
  coding: /\b(build|implement|fix(es)?|refactor|bug|unit tests?|typecheck|code|draft pr|open a pr|pull request|merge request|closes #\d+)\b/gi,
  ops: /\b(deploy|restart|release|roll ?back|backup|rotate|server|disk|cron|monitor|health ?check|dns|certificate|sync)\b/gi,
}

const AREA_WORDS: Record<string, RegExp> = {
  "hub-ui": /\b(hub|dashboard|sidebar|hub page|settings page|button|tooltip)\b/gi,
  voice: /\b(voice|speech|phone call|transcri(pt|be|ption)|microphone|speaker)\b/gi,
  queue: /\b(queue|slots?|due times?|admission|estimates?)\b/gi,
}

/** Words the nightly learning added: work whose ask says `word` gets the
 *  value `to` instead of `from` in that facet. */
export interface SplitRule { facet: "project" | "area" | "requester"; from: string; word: string; to: string }
/** Two values that behave the same, read as one. */
export interface MergeRule { facet: "project" | "area" | "requester" | "channel"; from: string; to: string }
export interface LabelRules { merges: MergeRule[]; splits: SplitRule[] }
export const NO_RULES: LabelRules = { merges: [], splits: [] }

export interface LabelInput {
  /** The ask, as it came. */
  text: string
  headline?: string | null
  channel: string
  chatId: string
  project?: string | null
  homeLink?: string | null
  /** Who asked: an agent, a person, `cron:<id>`, `workflow:<run>`. */
  requester?: string | null
  /** The workflow of a workflow run, when it is known. */
  workflowId?: string | null
  /** The `work` word the doer gave. */
  work?: string | null
  /** The labels of the issue it is about. */
  issueLabels?: readonly string[]
}

const hits = (re: RegExp, s: string) => s.match(re)?.length ?? 0

/** The name with the most words in `s`; a tie goes to the first listed. */
function mostHits<T extends string>(rules: Record<T, RegExp>, s: string): T | null {
  let best: T | null = null
  let n = 0
  for (const name of Object.keys(rules) as T[]) {
    const h = hits(rules[name], s)
    if (h > n) { best = name; n = h }
  }
  return best
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 80)

/** `owner/repo` of an issue address: `owner/repo#12`, `group/p!3`, or its URL. */
export function projectOfLink(link: string | null | undefined): string | null {
  if (!link) return null
  const url = /^https?:\/\/[^/\s]+\/(.+?)(?:\/-)?\/(?:issues|pull|merge_requests|commit)\/[\w-]+/i.exec(link)
  if (url) return clean(url[1])
  const ref = /^([\w.-]+(?:\/[\w.-]+)+)[#!]\d+$/.exec(link.trim())
  return ref ? clean(ref[1]) : null
}

/** An issue address inside the words of an ask, as `owner/repo`. */
function projectInWords(s: string): string | null {
  const url = /https?:\/\/[^/\s]+\/[^\s)>"']+?\/(?:issues|pull|merge_requests)\/\d+/i.exec(s)
  if (url) return projectOfLink(url[0])
  const ref = /(?:^|[\s(])([\w.-]+(?:\/[\w.-]+)+[#!]\d+)\b/.exec(s)
  return ref ? projectOfLink(ref[1]) : null
}

const ID_ONLY = /^(?:[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}|\d{6,})$/i

/** Who asked, with one-off ids taken out: a workflow run is named by its
 *  workflow, a schedule by its id. Null when only an id is left. */
export function requesterLabel(requester: string | null | undefined, workflowId?: string | null): string | null {
  if (!requester) return null
  const r = clean(requester)
  if (r.startsWith("workflow:")) return workflowId ? `workflow:${clean(workflowId)}` : null
  return !r || ID_ONLY.test(r) ? null : r
}

const bare = (label: string) => label.trim().toLowerCase()

export function kindOf(i: LabelInput): Kind | null {
  const said = i.work ? WORK_KIND[clean(i.work)] : undefined
  if (said) return said
  const words = `${i.headline ?? ""}\n${i.text.slice(0, ASK_CHARS)}`
  // An ask to review a bug fix is a review, whatever the issue is.
  const byWords = mostHits(KIND_WORDS, words)
  if (byWords === "review") return byWords
  for (const l of i.issueLabels ?? []) {
    const k = ISSUE_LABEL_KIND[bare(l)]
    if (k) return k
  }
  return byWords ?? (clean(i.channel) === "cron" ? "ops" : null)
}

export function areaOf(i: LabelInput): string | null {
  const given = (i.issueLabels ?? []).map(bare).find((l) => l.startsWith("area/") || l.startsWith("area:"))
  if (given) return given.slice(5).trim() || null
  return mostHits(AREA_WORDS, `${i.headline ?? ""}\n${i.text.slice(0, ASK_CHARS)}`)
}

/** Everything but the size, which needs the agent's history (sizeAtArrival). */
export function labelsOf(i: LabelInput): Labels {
  const channel = clean(i.channel).split("@")[0]
  const out: Labels = {}
  const put = (f: Facet, v: string | null | undefined) => { if (v) out[f] = v }
  const chat = /^(.+):(?:issue|pull|merge_request):\d+$/.exec(i.chatId)
  put("project", i.project ? clean(i.project) : projectOfLink(i.homeLink) ?? (chat ? clean(chat[1]) : null) ?? projectInWords(i.text.slice(0, ASK_CHARS)))
  put("kind", kindOf(i))
  put("area", areaOf(i))
  put("requester", requesterLabel(i.requester, i.workflowId))
  put("channel", channel)
  return out
}

const escaped = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export const hasWord = (text: string, word: string) =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped(word)}(?=$|[^\\p{L}\\p{N}])`, "iu").test(text)

/** `labels` with the learned splits, then merges, applied. Without the
 *  words of the ask only the merges apply. */
export function applyRules(labels: Labels, rules: LabelRules, text?: string): Labels {
  if (!rules.merges.length && !rules.splits.length) return labels
  const out = { ...labels }
  if (text !== undefined) {
    for (const s of rules.splits) {
      if (out[s.facet] === s.from && hasWord(text, s.word)) out[s.facet] = s.to
    }
  }
  for (const m of rules.merges) if (out[m.facet] === m.from) out[m.facet] = m.to
  return out
}

// ── Size ──────────────────────────────────────────────────────────────────

/** Active minutes up to which work is small, and up to which it is medium. */
export interface SizeCuts { small: number; medium: number }
/** Used until an agent has enough finished work of its own. */
export const DEFAULT_SIZE_CUTS: SizeCuts = { small: 10, medium: 45 }

export function sizeOfMinutes(minutes: number, cuts: SizeCuts): Size {
  return minutes <= cuts.small ? "small" : minutes <= cuts.medium ? "medium" : "large"
}

/** The size an issue's `diff-XS`…`diff-XL` label stands for. */
export function sizeOfIssueLabels(labels: readonly string[] | undefined): Size | null {
  for (const l of labels ?? []) {
    const m = /^(?:diff|size)[-/:](xs|s|m|l|xl)$/i.exec(l.trim())
    if (m) return ({ xs: "small", s: "small", m: "medium", l: "large", xl: "large" } as const)[m[1].toLowerCase() as "xs"]
  }
  return null
}

/** The size known before the work starts, in this order: the issue's own
 *  label, the minutes the doer said, what earlier work like it took. Null
 *  when none says: then no size is used. */
export function sizeAtArrival(i: { issueLabels?: readonly string[]; estimateMinutes?: number | null; earlierMinutes?: number | null }, cuts: SizeCuts): Size | null {
  const labelled = sizeOfIssueLabels(i.issueLabels)
  if (labelled) return labelled
  if (i.estimateMinutes && i.estimateMinutes > 0) return sizeOfMinutes(i.estimateMinutes, cuts)
  return i.earlierMinutes && i.earlierMinutes > 0 ? sizeOfMinutes(i.earlierMinutes, cuts) : null
}
