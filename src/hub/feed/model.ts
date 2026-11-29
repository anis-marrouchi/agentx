// --- The feed in React: what it reads and the sums on it (#2101) ---
//
// The rules are the old feed's own: the state set, its groups and order,
// tab membership and counts, one relative time, and the excerpt all come
// from wall-feed-model.ts, which the old Hub injects into its script. This
// file only adds what React needs around them: the post's shape, which run
// of the live snapshot works on a post, the search box, and the address.
//
// Plain data and pure functions, so the tests check them without a browser.
import type { WallOwnerCard, WallPost } from "../../daemon/wall-api"
import { fdCounts, fdGroupPosts, fdInTab, fdSortBy, fdState, fdStates } from "../../daemon/ui/pages/wall-feed-model"
import { wsFold } from "../../daemon/ui/pages/wall-sidebar"
import { ltIssueRef, ltRequestId, type LtTask } from "../../daemon/ui/pages/wall-tree"
import { buildHash } from "../router"

/** The review id (pages.ts); the old feed stays on `#status=open`. */
export const FEED_PAGE = "feed-preview"
/** The List view's review id; the old List stays on `#view=list`. */
export const LIST_PAGE = "list-preview"
/** Every node's posts, quick (what is cached now), as the old feed reads them. */
export const FEED_URL = "/api/admin/wall?peer=fleet&days=7&quick=1"
/** After this long without a good read, "Synced" turns into "Not synced since". */
export const FEED_STALE_MS = 120_000

/** The part of a Wall post the feed draws. */
export type FeedPost = Pick<WallPost,
  "id" | "state" | "headline" | "need" | "owner" | "project" | "lastMoveAt" | "runs" | "runMs" | "lastFailure" | "lastRun" | "result" | "blocked"
> & {
  ownerCards?: WallOwnerCard[]
  goal?: WallPost["goal"]
  /** Set on posts read across the mesh: the node that keeps it. */
  node?: { name?: string; peer?: string | null } | null
  /** Open copies folded into this one (wsFold). */
  copies?: string[]
} & Partial<Pick<WallPost, "home" | "group" | "blockedBy" | "estimateMinutes" | "failedRuns" | "forgeState" | "concurrent" | "awaitingQa">>
export interface FeedReply { posts?: FeedPost[]; pending?: boolean; owner?: boolean }

/** The live snapshot's part the feed reads: who runs what, on which node. */
export interface FeedLive { nodes?: { url?: string; name?: string; agents?: { id: string; name?: string; runningTasks?: LtTask[] }[] }[] }

/** The status tabs, as on the old feed (WALL_STATUS_TABS in wall.ts). */
export const FEED_TABS: ReadonlyArray<readonly [string, string]> = [
  ["open", "Open"], ["in_progress", "Working"], ["waiting", "Waiting"], ["failed", "Failed"], ["done", "Done"], ["", "All"],
]

const OPEN = ["in_progress", "waiting_owner", "waiting_other", "needs_attention"]
export const isOpen = (p: { state: string }) => OPEN.includes(p.state)

/** The run of this post going on now, with its node, or null. */
export function liveRunOf(p: FeedPost, live: FeedLive | null | undefined): { node: string; task: string; agent: string } | null {
  for (const n of live?.nodes ?? []) {
    for (const a of n.agents ?? []) {
      for (const t of a.runningTasks ?? []) {
        if (ltRequestId(t) === p.id || (p.lastRun && t.id === p.lastRun.taskId)) return { node: n.url || "", task: t.id, agent: a.id }
      }
    }
  }
  return null
}

/** A post's state in the one set, knowing what runs now. */
export function feedState(p: FeedPost, live: FeedLive | null | undefined): string {
  return fdState(p, !!liveRunOf(p, live))
}

/** Display names from the live snapshot; an agent it does not list keeps its id. */
export function agentNames(live: FeedLive | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const n of live?.nodes ?? []) for (const a of n.agents ?? []) if (!out[a.id]) out[a.id] = a.name || a.id
  return out
}

/** Does a post match the search words: its title, words, owner, project or id. */
export function feedMatches(p: FeedPost, q: string): boolean {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = [p.headline, p.need, p.owner, p.project, p.id, p.result?.text].filter(Boolean).join(" ").toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** The filters in the address. `grp` is the List's Group by (the feed has none). */
export interface FeedFilters { status: string; q: string; owner: string; project: string; grp: string }

/** The filters from the address; both views open on Open. */
export function feedFilters(params: URLSearchParams): FeedFilters {
  return {
    status: params.has("status") ? params.get("status") || "" : "open", q: params.get("q") || "", owner: params.get("owner") || "", project: params.get("project") || "",
    grp: params.get("grp") || "",
  }
}

/** The address for these filters, on a review id (the feed's unless named). */
export function feedHash(f: Partial<FeedFilters>, page = FEED_PAGE): string {
  return buildHash({ page, status: f.status === undefined ? "open" : f.status || "all", q: f.q, owner: f.owner, project: f.project, grp: page === LIST_PAGE ? f.grp : "" })
}

/** Feed | List: the other view with the same filters, on its review id when
 *  this viewer has it (`pages`, the boot's), else on the old Hub's address. */
export function viewHash(view: "feed" | "list", f: Partial<FeedFilters>, pages: readonly string[]): string {
  const page = view === "list" ? LIST_PAGE : FEED_PAGE
  if (pages.includes(page)) return feedHash(f, page)
  return buildHash({ status: f.status === undefined ? "open" : f.status, view: view === "list" ? "list" : "", q: f.q, owner: f.owner, project: f.project, grp: view === "list" ? f.grp : "" })
}

/** What the feed shows: one post per item (wsFold), the filters other than
 *  status applied, then the tab's posts and their groups, and each tab's count
 *  over the same posts (so a count never says more than its tab shows). */
export function feedView(posts: FeedPost[], f: FeedFilters, live: FeedLive | null | undefined) {
  const rest = wsFold(posts, isOpen).filter((p) => (!f.owner || p.owner === f.owner) && (!f.project || p.project === f.project) && feedMatches(p, f.q))
  const states = new Map(rest.map((p) => [p.id, feedState(p, live)]))
  const stateOf = (p: FeedPost) => states.get(p.id) as string
  const status = f.status === "all" ? "" : f.status
  const shown = rest.filter((p) => fdInTab(stateOf(p), status))
  return {
    posts: shown,
    groups: fdGroupPosts(shown, stateOf),
    counts: fdCounts([...states.values()], FEED_TABS.map((t) => t[0])),
    stateOf,
    total: shown.length,
  }
}

/** The state's icon, word and tone (wall-feed-model.ts fdStates). */
export const stateInfo = (s: string) => fdStates()[s] ?? fdStates().cancelled

/** One or two letters for an author: one-word agents get one (C for Coder). */
export function initials(name: string): string {
  const w = String(name).replace(/[-_.@]+/g, " ").trim().split(/\s+/).filter(Boolean)
  if (!w.length) return "?"
  return (w.length > 1 ? w[0][0] + w[1][0] : w[0][0]).toUpperCase()
}

/** "in 4 h", "in 12 min": when a card expires, as the old feed says it. */
export function until(ms: number, now = Date.now()): string {
  const s = (ms - now) / 1000
  if (s <= 0) return "passed"
  if (s < 5400) return "in " + Math.max(1, Math.round(s / 60)) + " min"
  if (s < 129600) return "in " + Math.round(s / 3600) + " h"
  return "in " + Math.round(s / 86400) + " d"
}

/** The exact local time with its UTC offset, for a time's tooltip. */
export function stamp(ms: number): string {
  const d = new Date(ms)
  const p2 = (n: number) => (n < 10 ? "0" : "") + n
  let off = -d.getTimezoneOffset()
  const sign = off >= 0 ? "+" : "-"
  off = Math.abs(off)
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())} UTC${sign}${p2(Math.floor(off / 60))}:${p2(off % 60)}`
}

/** Whole minutes of run time. */
export const mins = (ms: number | null | undefined) => Math.round((ms || 0) / 60000)

/** The one line under a post that waits on someone else, or "". */
export function waitLine(p: FeedPost, now = Date.now()): string {
  if (p.blocked) return `Waits on ${p.blocked.who}: ${p.blocked.why}`
  const c = p.ownerCards?.[0]
  if (c) return `Waits on you: ${c.title}, ${c.expiresAt <= now ? "its card expired" : "card expires " + until(c.expiresAt, now)}`
  if (p.state === "waiting_owner") return "Waits on you"
  return ""
}

/** The old Hub's address of a post (it opens there until the Task page moves). */
export const postHash = (id: string) => buildHash({ status: "open", post: id })

// --- The List view (#2101 R3): the same posts as a table ---
//
// The old List's columns, sort, Group by and cap (wall-feed.client.ts), as
// data, so the React table and its tests read one set of rules.

/** Status, Task, Owner, Project, Idle, Waits on, Time; then the ones a reader adds. */
export const LIST_COLS: ReadonlyArray<readonly [string, string]> = [
  ["state", "Status"], ["post", "Task"], ["owner", "Owner"], ["project", "Project"], ["idle", "Idle"], ["blocked", "Waits on"], ["time", "Time"],
]
export const LIST_MORE: ReadonlyArray<readonly [string, string]> = [["node", "Node"], ["runs", "Runs"], ["group", "Group"]]
/** Columns of numbers: right-aligned, tabular. */
export const LIST_NUM: ReadonlySet<string> = new Set(["idle", "time", "runs"])
/** Group by, as the old List offers it. */
export const LIST_GROUP_BY: ReadonlyArray<readonly [string, string]> = [["", "Nothing"], ["owner", "Owner"], ["project", "Project"], ["blocked", "Blocked by"]]
/** An open task this many days still is amber in Idle. */
export const LIST_OLD_DAYS = 3

/** The extra columns kept in this browser (the old List's key), known ones only. */
export function listExtraRead(raw: string | null): string[] {
  let v: unknown = []
  try { v = JSON.parse(raw || "[]") } catch { v = [] }
  return Array.isArray(v) ? v.filter((k): k is string => LIST_MORE.some((c) => c[0] === k)) : []
}
export function listColumns(extra: readonly string[]): Array<readonly [string, string]> {
  return [...LIST_COLS, ...LIST_MORE.filter((c) => extra.includes(c[0]))]
}

/** "2 d", "1 h", "38 m": how long it has not moved. */
export function idleText(lastMoveAt: number, now = Date.now()): string {
  const m = Math.max(0, Math.floor((now - lastMoveAt) / 60000))
  return m < 60 ? m + " m" : m < 1440 ? Math.floor(m / 60) + " h" : Math.floor(m / 1440) + " d"
}

/** The chat a post came from, "channel · chat". */
export const groupKey = (p: FeedPost) => (p.group ? p.group.channel + " · " + p.group.chatId : "")

/** "#2258" from the post's issue or PR home, or "". */
export function issueRef(p: FeedPost): string {
  const r = p.home ? ltIssueRef(p.home.link) : ""
  const m = r ? /[#!]\d+$/.exec(r) : null
  return m ? m[0] : ""
}

/** Spent minutes over the estimate. */
export const overEstimate = (p: FeedPost) => !!p.estimateMinutes && mins(p.runMs) > p.estimateMinutes

/** The words under a row's state: the forge disagrees, runs overlap, QA waits. */
export function listFlags(p: FeedPost): string[] {
  const out: string[] = []
  const forge = p.forgeState ? (p.forgeState.provider === "github" ? "GitHub" : "GitLab") : ""
  if (p.forgeState?.mismatch === "forge-closed") out.push("Closed on " + forge)
  if (p.forgeState?.mismatch === "forge-open") out.push("Open on " + forge)
  if (p.concurrent?.length) out.push((p.concurrent[0].runs || []).length + " runs going")
  if (p.awaitingQa) out.push("Awaiting QA")
  return out
}

/** Who a row waits on: you for a card, else the blocker, else nobody (""). */
export const waitsOn = (p: FeedPost, state: string) => (state === "needs" ? "You" : p.blocked ? p.blocked.who : "")

export interface ListSort { key: string; dir: 1 | -1 }
/** The List opens on Idle, the longest still first. */
export const LIST_SORT: ListSort = { key: "idle", dir: -1 }
/** A header click: a new column falls first, the same one turns round. */
export const nextSort = (s: ListSort, key: string): ListSort => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : -1 })

/** The value a column sorts by: the state in its order, idle as age. */
export function listSortVal(p: FeedPost, key: string, state: string): string | number {
  switch (key) {
    case "state": return stateInfo(state).order
    case "idle": return -p.lastMoveAt
    case "runs": return p.runs
    case "time": return p.runMs
    case "owner": return p.owner
    case "project": return p.project || ""
    case "node": return p.node?.name || ""
    case "blocked": return p.blocked?.who || ""
    case "group": return groupKey(p)
    default: return p.headline
  }
}

/** The posts in the column's order; ties keep their order (no shuffle on refresh). */
export function listSorted(posts: FeedPost[], sort: ListSort, stateOf: (p: FeedPost) => string): FeedPost[] {
  return fdSortBy(posts, (p) => listSortVal(p, sort.key, stateOf(p)), sort.dir)
}

/** The group a row goes under for Group by `by`, as the old List names it. */
export function listGroupOf(p: FeedPost, by: string, nameOf: (id: string) => string): { key: string; label: string } {
  if (by === "owner") return { key: p.owner, label: nameOf(p.owner) }
  if (by === "project") return p.project ? { key: p.project, label: p.project } : { key: "~", label: "Other" }
  const b = p.blockedBy
  if (!b) return { key: "~none", label: "No blocker recorded" }
  if (b.kind === "owner") return { key: "~owner", label: "The owner" }
  if (b.kind === "person") return { key: "person:" + b.who, label: b.who + " (outside person)" }
  return { key: "agent:" + b.who, label: "@" + b.who }
}

/** Sorted rows in groups, in the order each group first shows; one group with no label when not grouped. */
export function listGroups(rows: FeedPost[], by: string, nameOf: (id: string) => string): Array<{ key: string; label: string; posts: FeedPost[] }> {
  if (!by) return [{ key: "", label: "", posts: rows }]
  const out: Array<{ key: string; label: string; posts: FeedPost[] }> = []
  const at = new Map<string, number>()
  for (const p of rows) {
    const g = listGroupOf(p, by, nameOf)
    if (!at.has(g.key)) { at.set(g.key, out.length); out.push({ ...g, posts: [] }) }
    out[at.get(g.key)!].posts.push(p)
  }
  return out
}

/** The line under the table. */
export function listFoot(shown: number, total: number, open: boolean): string {
  return `${shown} of ${total}${open ? " open tasks" : " tasks"}. Time in minutes, spent / estimate.`
}
