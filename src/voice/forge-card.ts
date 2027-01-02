import { CARD_ROWS, type Drawing } from "@/agents/visual-answers"
import type { TappedDraw } from "./draw-tap"
import { forgeChecksReader, PASSED } from "@/requests/checkers/checks"
import { forgeGet, forgeHeaders, parseRef, type ForgeConnectors } from "@/requests/checkers/issue"

// --- The facts on a card in Lumen (#3982) ---
//
// An agent names an issue, or a pull or merge request, by its web address and nothing else. AgentX reads
// what stands on the card itself, here, in one shape for GitHub and GitLab:
// no agent writes a title, a state or a figure on a card. A card that cannot
// be read is left out, with the reason in the log.

interface CardBase {
  forge: "github" | "gitlab"
  project: string
  number: number
  title: string
  url: string
  /** When AgentX read it, epoch ms. */
  read: number
}

export interface IssueCard extends CardBase {
  what: "issue"
  state: "open" | "closed"
  owners: string[]
  /** Ticked and all boxes of the checklist in its text; 0 of 0 without one. */
  done: number
  total: number
  /** The last thing that happened: a comment and who wrote it, or any other change. Epoch ms. */
  moved: { at: number; by?: string }
}

/** What holds a merge back. "rules": the site refuses and does not say why. "unknown": the site has not worked it out yet. */
export type Block = "none" | "draft" | "conflicts" | "behind" | "changes" | "failed" | "running" | "review" | "threads" | "rules" | "unknown"

/** A pull request on GitHub, a merge request on GitLab. */
export interface ChangeCard extends CardBase {
  what: "change"
  state: "open" | "draft" | "merged" | "closed"
  /** Files it changes, null when the site has not counted them; `over`: at least this many. */
  files: number | null
  over?: true
  /** Lines; GitLab does not give them. */
  added?: number
  removed?: number
  /** The checks of its newest commit; null when they could not be read. */
  checks: { passed: number; failed: number; running: number } | null
  blocks: { why: Block; by?: string }
  /** When and by whom it was merged or closed. */
  ended?: { at: number; by?: string }
}

/** An issue that is a test: what to try, how it ended, and which issue it proves. */
export interface TestCard extends CardBase {
  what: "test"
  result: "passed" | "failed" | "none"
  /** Ticked and all steps. Many testers tick none, so 0 done says nothing about the result. */
  done: number
  steps: number
  /** Who set the result and when, where the site tells. */
  tested?: { at: number; by?: string }
  /** Who is to test it. */
  owners: string[]
  /** The issue it proves. */
  proves?: { number: number; title?: string }
}

export type ForgeCard = IssueCard | ChangeCard | TestCard

export type CardReader = (ref: string) => Promise<ForgeCard | { error: string }>

const TITLE_MAX = 120
const SITE_MAX = 40
/** The card comes with spoken words: later than this it is no use. */
const READ_MS = 5_000
/** What a test's card can do without, such as the title of the issue it proves: a big issue can take GitLab five seconds. */
const EXTRA_MS = 2_000
/** A comment also moves the issue's own time, a moment later. */
const SAME_MOVE_MS = 60_000

/** Ticked and all boxes: "- [x] done", "* [ ] not yet", "1. [ ] also". Not those in a block of code. */
export function checklistOf(text: unknown): { done: number; total: number } {
  const plain = String(text ?? "").replace(/^ *(```|~~~)[\s\S]*?^ *\1/gm, "")
  const boxes = [...plain.matchAll(/^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]/gm)]
  return { done: boxes.filter((b) => b[1] !== " ").length, total: boxes.length }
}

const labelsOf = (b: any): string[] => (Array.isArray(b?.labels) ? b.labels : []).map((l: any) => String(l?.name ?? l))
/** "Pass", "Failed", "QA::Pass". */
const resultOf = (label: string): "passed" | "failed" | null => {
  const m = /^(?:.*::)?\s*(pass|fail)(?:ed)?$/i.exec(label.trim())
  return m ? (m[1].toLowerCase() === "pass" ? "passed" : "failed") : null
}

/** A test, by its label or its title. "Test: ..." alone is not enough: work on the tests of a project is often called that. */
function isTest(b: any): boolean {
  const labels = labelsOf(b), title = String(b?.title ?? "")
  return b?.issue_type === "test_case" || labels.some((l) => /^(?:.*::)?test[ -]?case$/i.test(l)) || /^test case\s*:/i.test(title) || (/^test\s*:/i.test(title) && labels.some((l) => /^qa$/i.test(l)))
}

/** The steps of a test: the boxes or numbered lines under its heading "Steps", else every box. The boxes "Pass" and "Fail" are its result. */
export function stepsOf(text: unknown): { done: number; steps: number } {
  const lines = String(text ?? "").replace(/^ *(```|~~~)[\s\S]*?^ *\1/gm, "").split("\n")
  const level = (l: string) => /^ *(#{1,6}) /.exec(l)?.[1].length ?? (/^ *\*\*[^*]+\*\*:? *$/.test(l) ? 7 : 0)
  const from = lines.findIndex((l) => level(l) > 0 && /\bsteps?\b|étapes|خطوات/i.test(l))
  const after = from < 0 ? [] : lines.slice(from + 1)
  const end = after.findIndex((l) => level(l) > 0 && level(l) <= level(lines[from]))
  const under = end < 0 ? after : after.slice(0, end)
  const plain = (ls: string[]) => ls.filter((l) => !/\] *\**(?:pass|fail)(?:ed)?\** *$/i.test(l)).join("\n")
  const own = checklistOf(plain(under))
  const numbered = own.total ? 0 : under.filter((l) => /^ {0,1}\d+[.)] /.test(l)).length
  if (numbered) return { done: 0, steps: numbered }
  const all = own.total ? own : checklistOf(plain(lines))
  return { done: all.done, steps: all.total }
}

/** What a test's card says beyond its title. */
async function testOf(hub: boolean, b: any, base: string, headers: Record<string, string>, doFetch: typeof fetch, extraMs: number): Promise<Omit<TestCard, keyof CardBase | "owners">> {
  const text = String((hub ? b.body : b.description) ?? "")
  const named = Number(/#(\d+)/.exec(String(b.title))?.[1] ?? /(?:test case for|related issue|source|proves|verifies)\W{0,6}#(\d+)/i.exec(text)?.[1]) || null
  const extra = async (url: string): Promise<any> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), extraMs) })
    const got = await Promise.race([forgeGet(doFetch, url, headers), late])
    clearTimeout(timer)
    return got?.ok ? got.body : null
  }
  const list = async (path: string): Promise<any[]> => { const body = await extra(`${base}/${path}`); return Array.isArray(body) ? body : [] }
  const [events, proved, links] = await Promise.all([
    list(hub ? "events?per_page=100" : "resource_label_events?per_page=100"),
    // GitLab gives an issue from a list about three times faster than alone
    named ? extra(hub ? base.replace(/\d+$/, String(named)) : base.replace(/\/\d+$/, `?iids[]=${named}`)) : null,
    named || hub ? [] : list("links"),
  ])

  const labels = labelsOf(b).filter(resultOf)
  const set = events
    .filter((e) => (hub ? e?.event === "labeled" : e?.action === "add") && labels.includes(String(e?.label?.name)) && Number.isFinite(Date.parse(e?.created_at)))
    .sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at)).at(-1)
  const ticked = [...text.matchAll(/\[[xX]\] *\**(pass|fail)(?:ed)?\** *$/gim)].map((m) => resultOf(m[1])!)
  // both labels, or both boxes: the one set last counts, and without that nobody can tell
  const said = new Set(labels.length ? labels.map((l) => resultOf(l)!) : ticked)
  const result = set ? resultOf(String(set.label.name))! : said.size === 1 ? [...said][0] : "none"
  const by = nameOf(hub, hub ? set?.actor : set?.user)
  const link = links.find((l) => l?.project_id === b.project_id && !isTest(l))
  const number = named ?? (Number(link?.iid) || null)
  const title = oneLine(named ? (hub ? proved : proved?.[0])?.title : link?.title)
  return {
    what: "test", result, ...stepsOf(text),
    ...(set ? { tested: { at: Date.parse(set.created_at), ...(by ? { by } : {}) } } : {}),
    ...(number ? { proves: { number, ...(title ? { title } : {}) } } : {}),
  }
}

/** Which forge a web address is on: only github.com and this node's own GitLab. */
function forgeOf(ref: string, connectors: ForgeConnectors): "github" | "gitlab" | null {
  let u: URL
  try { u = new URL(ref) } catch { return null }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null
  if (u.hostname === "github.com") return "github"
  try { return connectors.gitlab && new URL(connectors.gitlab.url).host === u.host ? "gitlab" : null } catch { return null }
}

const oneLine = (v: unknown): string => { const t = String(v ?? "").replace(/\s+/g, " ").trim(); return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t }
const nameOf = (hub: boolean, p: any): string => String((hub ? p?.login : p?.name ?? p?.username) ?? "").trim()

/** GitLab's own word for what holds a merge back. Those not here are a rule of the project. */
const GITLAB_BLOCK: Record<string, Block> = {
  mergeable: "none", draft_status: "draft", conflict: "conflicts", broken_status: "conflicts", need_rebase: "behind",
  requested_changes: "changes", not_approved: "review", discussions_not_resolved: "threads", ci_still_running: "running",
  checking: "unknown", unchecked: "unknown", preparing: "unknown", approvals_syncing: "unknown",
}
const GITHUB_BLOCK: Record<string, Block> = { clean: "none", unstable: "none", has_hooks: "none", draft: "draft", dirty: "conflicts", behind: "behind", blocked: "rules" }

/** Who last asked for changes and has not approved since. A plain comment takes nothing back. */
function changesAskedBy(reviews: any[]): string | undefined {
  const last = new Map<string, string>()
  for (const r of reviews) if (r?.state !== "COMMENTED" && r?.state !== "PENDING") last.set(nameOf(true, r?.user), r?.state)
  return [...last].find(([, state]) => state === "CHANGES_REQUESTED")?.[0]
}

/** What a pull or merge request's card says beyond its title: what it changes, its checks, and what holds the merge back. */
async function changeOf(hub: boolean, b: any, at: { project: string; number: number }, base: string, headers: Record<string, string>, connectors: ForgeConnectors, doFetch: typeof fetch): Promise<Omit<ChangeCard, keyof CardBase>> {
  const closed = b.state === "closed" || b.state === "merged"
  const merged = hub ? !!b.merged : b.state === "merged"
  const sha = String((hub ? b.head?.sha : b.sha) ?? "").toLowerCase()
  const [seen, reviews] = await Promise.all([
    sha ? forgeChecksReader(connectors, doFetch)(hub ? "github" : "gitlab", at.project, at.number, sha) : null,
    hub && !closed ? forgeGet(doFetch, `${base}/reviews?per_page=100`, headers) : null,
  ])
  const failed = seen && !("error" in seen) ? seen.finished.filter((c) => !PASSED.has(c.conclusion)).length : 0
  const checks = seen && !("error" in seen) ? { passed: seen.finished.length - failed, failed, running: seen.running.length } : null
  // GitHub works out whether it can be merged only once somebody asks, so ask a second time.
  if (hub && !closed && b.mergeable_state === "unknown") {
    const again = await forgeGet(doFetch, base, headers)
    if (again.ok) b = again.body
  }

  let blocks: ChangeCard["blocks"] = { why: hub ? GITHUB_BLOCK[b.mergeable_state] ?? "unknown" : GITLAB_BLOCK[b.detailed_merge_status] ?? (b.detailed_merge_status ? "rules" : "unknown") }
  if (closed) blocks = { why: "none" }
  else if (blocks.why === "rules" && (hub || b.detailed_merge_status === "ci_must_pass")) {
    // GitHub says only that it is blocked; the reason is the first of these that is true.
    const asked = reviews?.ok && Array.isArray(reviews.body) ? changesAskedBy(reviews.body) : undefined
    const reviewer = hub ? nameOf(true, b.requested_reviewers?.[0]) || String(b.requested_teams?.[0]?.name ?? "") : ""
    if (asked) blocks = { why: "changes", by: asked }
    else if (checks?.failed) blocks = { why: "failed" }
    else if (checks?.running) blocks = { why: "running" }
    else if (reviewer) blocks = { why: "review", by: reviewer }
  }

  const ended = Date.parse(merged ? b.merged_at : b.closed_at)
  const by = nameOf(hub, merged ? b.merged_by ?? b.merge_user : hub ? null : b.closed_by)
  const files = hub ? b.changed_files : parseInt(b.changes_count, 10)
  return {
    what: "change",
    state: merged ? "merged" : closed ? "closed" : b.draft ? "draft" : "open",
    files: Number.isInteger(files) ? files : null,
    ...(!hub && String(b.changes_count).endsWith("+") ? { over: true as const } : {}),
    ...(hub && Number.isInteger(b.additions) && Number.isInteger(b.deletions) ? { added: b.additions, removed: b.deletions } : {}),
    checks, blocks,
    ...(closed && Number.isFinite(ended) ? { ended: { at: ended, ...(by ? { by } : {}) } } : {}),
  }
}

/** Reads one issue (with its newest comment), one test (with its result and the issue it proves), or one pull or merge request (with its checks and reviews), for its card. */
export function forgeCardReader(connectors: ForgeConnectors, doFetch: typeof fetch = fetch, now: () => number = Date.now, extraMs = EXTRA_MS): CardReader {
  return async (ref) => {
    const forge = forgeOf(ref, connectors)
    const at = forge && parseRef(forge, ref)
    if (!forge || !at) return { error: "not the web address of an issue or a pull or merge request on GitHub or on this computer's GitLab" }
    const hub = forge === "github"
    // Public projects on GitHub need no connection.
    const all = { ...connectors, github: connectors.github ?? { apiUrl: "https://api.github.com" } }
    const headers = forgeHeaders(forge, all)
    const base = hub
      ? `${all.github.apiUrl.replace(/\/$/, "")}/repos/${at.project}/${at.mr ? "pulls" : "issues"}/${at.number}`
      : `${connectors.gitlab!.url.replace(/\/$/, "")}/api/v4/projects/${encodeURIComponent(at.project)}/${at.mr ? "merge_requests" : "issues"}/${at.number}`
    const got = await forgeGet(doFetch, base, headers)
    if (!got.ok) return { error: got.error }
    const b = got.body
    if (b?.pull_request) return { error: "a pull request under the address of an issue: use its /pull/ address" }
    const title = oneLine(b?.title)
    const updated = Date.parse(b?.updated_at)
    if (!title || !Number.isFinite(updated)) return { error: "an answer without its title or time" }

    const same = {
      forge, project: at.project, number: at.number,
      title,
      url: String((hub ? b.html_url : b.web_url) ?? ref),
    }
    if (at.mr) return { ...same, ...await changeOf(hub, b, at, base, headers, all, doFetch), read: now() }

    const owners = (Array.isArray(b.assignees) ? b.assignees : []).map((p: any) => nameOf(hub, p)).filter(Boolean)
    if (isTest(b)) {
      // the card says that it is a test and what it proves, so its title says only what is tested
      const tested = title.replace(/^(?:task\s*:\s*)?test(?: case)?\s*:\s*/i, "").replace(/^#\d+\s*[–—:-]\s*/, "").replace(/\s*\((?:for )?#\d+\)$/i, "")
      return { ...same, title: tested || title, owners, ...await testOf(hub, b, base, headers, doFetch, extraMs), read: now() }
    }
    const written = Number(hub ? b.comments : b.user_notes_count) || 0
    // GitHub gives comments oldest first, so the newest is alone on the last page.
    const newest = written
      ? await forgeGet(doFetch, hub ? `${base}/comments?per_page=1&page=${written}` : `${base}/notes?per_page=20&sort=desc&order_by=created_at`, headers)
      : null
    const note = newest?.ok && Array.isArray(newest.body) ? newest.body.find((n: any) => !n?.system) : null
    const noted = Date.parse(note?.created_at)
    const by = nameOf(hub, hub ? note?.user : note?.author)
    return {
      what: "issue", ...same,
      state: b.state === "closed" ? "closed" : "open",
      owners,
      ...checklistOf(hub ? b.body : b.description),
      moved: by && noted >= updated - SAME_MOVE_MS ? { at: noted, by } : { at: updated },
      read: now(),
    }
  }
}

/** The site and the time under a card, on one line: "github.com · 10:24". The card's top line names the project and the number. */
function sourceOf(ref: string, read: number): string {
  const time = new Date(read).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  return `${new URL(ref).host.slice(0, SITE_MAX)} · ${time}`
}

/** The drawings with every card filled in. One that cannot be read is left out; the others stay. */
export async function fillCards(draw: Drawing[], read: CardReader, waitMs = READ_MS): Promise<TappedDraw> {
  const refused: string[] = []
  const filled = await Promise.all(draw.map(async (d): Promise<Drawing | null> => {
    if (d.kind !== "card") return d
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<{ error: string }>((r) => { timer = setTimeout(() => r({ error: "not read in time" }), waitMs) })
    const card = await Promise.race([read(String(d.ref)).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) })), late])
    clearTimeout(timer)
    if ("error" in card) { refused.push(`card: ${card.error}`); return null }
    // the agent may not know that an issue is a test: a row this card does not have is left out, never the card
    const own = d.items.filter((i) => CARD_ROWS[card.what].includes(String(i.row)))
    return { ...d, items: own.length ? own : [{ ...d.items[0], row: "title" }], card, source: sourceOf(String(d.ref), card.read) }
  }))
  return { draw: filled.filter((d): d is Drawing => !!d), refused }
}
