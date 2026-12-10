// --- The simple shell's side menu, as data (#2101, the approved orca mock) ---
//
// The React side menu (SideMenu.tsx) draws the same agent rows as the old
// Hub's side menu (#2388): GET /api/admin/hub/agents sends hubAgentRows'
// model, and the groups, their order, their words and the state icons come
// from hub-agents.ts itself, so the two menus cannot drift apart.
//
// Plain data and pure functions, so the tests check them without a browser.

import { haAskWords, haFace, haGroups, haStateIconName, type HaModel, type HaOpen, type HaRow, type HaState } from "../../daemon/ui/pages/hub-agents"

import { shortAgo } from "../tasks"
import type { ShellNavItem } from "../shell"

export { haStateWord, type HaAsk, type HaModel, type HaOpen, type HaRow, type HaState, type HaWorker } from "../../daemon/ui/pages/hub-agents"
import type { HaWorker } from "../../daemon/ui/pages/hub-agents"
import { chatHref, runHref } from "./latest"

/** The agent rows, grouped by state (board-dashboard.ts). */
export const HUB_AGENTS_URL = "/api/admin/hub/agents"

/** The rows asked for today: `dayStart` is the viewer's local midnight. */
export function hubAgentsUrl(now = new Date()): string {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return HUB_AGENTS_URL + "?dayStart=" + d.getTime()
}

/** Each state's lucide icon (orca-design recipes §9), from hub-agents.ts
 *  haStateIconName: the same table the Mac widget is made from (#2101 R11). */
export const STATE_ICON: Record<HaState, string> = {
  needs: haStateIconName("needs"), failed: haStateIconName("failed"), working: haStateIconName("working"),
  done: haStateIconName("done"), idle: haStateIconName("idle"),
}


export interface MenuGroup {
  id: string
  label: string
  /** The key its fold is kept under (HaOpen). */
  fold: keyof HaOpen
  /** The key of its "Show all" / "Show fewer", or null when it has none
   *  (its cap or fewer rows, a group that is never capped, or a search). */
  more: keyof HaOpen | null
  /** The rows drawn now (the group's first `cap` while capped: 5 for
   *  Needs you, 3 for Working, hub-agents.ts haGroups). */
  rows: HaRow[]
  /** Every row of the group that matches the search (Show all (N)). */
  total: number
  /** The number on its heading: Needs you shows Waiting on you's number
   *  (waiting.ts waitingCount) when it is known and nothing is searched;
   *  every other group, and any search, shows `total`. */
  count: number
  open: boolean
  capped: boolean
}

const matches = (r: HaRow, needle: string) =>
  !needle || r.name.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle)

/** The groups to draw, in the order of hub-agents.ts haGroups (Needs you,
 *  Working, Done today, Not working today), empty ones left out. Needs you
 *  and Working start open, the others folded. While searching, every group
 *  with a match is open and shows every match, and the counts are the
 *  matches (orca-design principle 8: counts follow the filter). `needs`
 *  is Waiting on you's number, put on the Needs you heading. */
export function menuGroups(m: HaModel, open: HaOpen, needle = "", needs?: number): MenuGroup[] {
  const q = needle.trim().toLowerCase()
  const out: MenuGroup[] = []
  for (const g of haGroups()) {
    const all = m.rows.filter((r) => g.states.includes(r.state) && matches(r, q))
    if (!all.length) continue
    const fold = g.fold as keyof HaOpen
    const more = (g.more || null) as keyof HaOpen | null
    const isOpen = q ? true : g.id === "needs" || g.id === "working" ? open[fold] !== false : !!open[fold]
    const capped = !q && !!more && !open[more] && all.length > g.cap
    out.push({ id: g.id, label: g.label, fold, more: !q && all.length > g.cap ? more : null, rows: capped ? all.slice(0, g.cap) : all, total: all.length, count: g.id === "needs" && !q && needs !== undefined ? needs : all.length, open: isOpen, capped })
  }
  return out
}

/** When this browser last opened each agent (#2101 R1). An agent never
 *  opened here counts from `since`, the first time the menu was drawn,
 *  so a first visit does not show every agent as unread. */
export interface MenuSeen { since: number; at: Record<string, number> }

/** The Agents header's three numbers (#2101 R1, Orca's "need you /
 *  unread / working"): `needs` is Waiting on you's number when known
 *  (waiting.ts waitingCount), else the Needs you rows; `unread` the
 *  agents whose run ended (done or failed) after they were last opened
 *  in this browser; `working` the agents working now. */
export function menuHeader(m: HaModel, seen: MenuSeen, needs?: number): { needs: number; unread: number; working: number } {
  const ended = (r: HaRow) => (r.state === "done" || r.state === "failed") && (r.at ?? 0) > (seen.at[r.id] ?? seen.since)
  return {
    needs: needs ?? m.rows.filter((r) => r.state === "needs").length,
    unread: m.rows.filter(ended).length,
    working: m.rows.filter((r) => r.state === "working").length,
  }
}

/** Every row in menu order (the rail lists them all, unfolded). */
export function menuRows(m: HaModel): HaRow[] {
  return haGroups().flatMap((g) => m.rows.filter((r) => g.states.includes(r.state)))
}

/** The rows of the agents this Hub knows when the grouped rows cannot be
 *  read: each listed once, as not working today. */
export function idleModel(agents: { id: string; name: string }[]): HaModel {
  const rows: HaRow[] = agents.map((a) => ({
    id: a.id, name: a.name, node: "", nodeUrl: "", color: null, face: haFace(a.name || a.id), state: "idle",
    line: "", ageMs: -1, at: 0, unread: 0, taskId: "", runs: 0, today: 0,
  }))
  return { rows, counts: { all: 0, working: 0, needs: 0, failed: 0, done: 0, idle: rows.length } }
}

/** The machines that do not answer, said once above the list (haDownHtml). */
export function downWords(down: string[] | undefined): string {
  const d = down ?? []
  if (!d.length) return ""
  const who = d.length === 1 ? d[0] : d.slice(0, -1).join(", ") + " and " + d[d.length - 1]
  return who + (d.length === 1 ? " is" : " are") + " not answering, so " + (d.length === 1 ? "its" : "their") + " agents are not listed."
}

/** A row's second line: what it is doing, or its state in words. */
export function rowLine(r: HaRow, word: string): string {
  return r.line || (r.state === "idle" ? "Nothing going" : word)
}

/** Its numbers in words: runs going now and runs today, zeros left out. */
export function rowStats(r: HaRow): string {
  const going = r.runs || 0, today = r.today || 0
  return [going ? going + " running now" : "", today ? today + (today === 1 ? " run" : " runs") + " today" : ""].filter(Boolean).join(", ")
}

// --- The workers under a working agent (#2145) ---

/** Workers drawn under a row; the rest are counted on a link to Sessions,
 *  where the live tree lists them all (orca-design C22: live lists 3). */
export const WORKER_CAP = 3

/** A worker's state icon (orca-design recipes §9): the agent states' icons,
 *  and Clock for waiting on others. */
export const WORKER_ICON: Record<HaWorker["state"], string> = {
  working: STATE_ICON.working, done: STATE_ICON.done, failed: STATE_ICON.failed, waiting: "clock",
}

/** The word for a worker's state (recipes §9). */
export function workerWord(s: HaWorker["state"]): string {
  return { working: "Working", done: "Done", failed: "Failed", waiting: "Waiting" }[s]
}

/** Where a worker opens, as the old Hub's tree links it (wall.client.ts
 *  workerHref): its run's Task page when its run is known, else its
 *  workflow, else its agent's chat. `nodeUrl` is the parent's machine. */
export function workerHref(w: HaWorker, nodeUrl: string): string {
  if (w.taskId && w.agentId) return runHref({ id: w.agentId, taskId: w.taskId, nodeUrl: w.nodeUrl || nodeUrl })
  if (w.workflowId) return "#page=workflows&w-open=" + encodeURIComponent(w.workflowId)
  return w.agentId ? chatHref(w.agentId) : ""
}

/** A working agent's other runs going (#3118), each with the link to its
 *  own run: the row opens the newest, these open the rest. */
export function moreRuns(r: Pick<HaRow, "id" | "nodeUrl" | "more">): { taskId: string; href: string; channel: string; line: string }[] {
  return (r.more ?? []).filter((x) => x && x.taskId).map((x) => ({
    taskId: x.taskId, href: runHref({ id: r.id, taskId: x.taskId, nodeUrl: r.nodeUrl }), channel: x.channel, line: x.line || "A run",
  }))
}

/** Who a worker is, in words: its agent and, on another machine, which. */
export function workerWho(w: HaWorker): string {
  return [w.agentName || (w.kind === "workflow" ? "Workflow" : ""), w.where ? "on " + w.where : ""].filter(Boolean).join(" ")
}

/** A Needs you row's words (#2505), as the old Hub's row says them
 *  (hub-agents.ts haAskWords): "4 for you" and "asked 40m". */
export function askWords(r: HaRow): { count: string; since: string } {
  return haAskWords(r, (ms) => shortAgo(0, ms))
}

// --- The search box: ⌘K and Enter ---

/** What a key press asks of the shell: ⌘K / Ctrl K opens the search,
 *  ⌘B / Ctrl B folds the menu (as in the old Hub, hub-nav.client.ts), ⌘J
 *  folds or shows the right column (hub-panels.ts). ⌘J only, not Ctrl J:
 *  that one is the browser's Downloads. */
export function shellShortcut(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): "search" | "fold" | "panel" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null
  const k = String(e.key || "").toLowerCase()
  if (k === "j") return e.metaKey && !e.ctrlKey ? "panel" : null
  return k === "k" ? "search" : k === "b" ? "fold" : null
}

/** What Enter in the search box opens: the first agent row drawn, else the
 *  first page link that matches. Null when nothing matches. */
export function firstHit(groups: MenuGroup[], links: { href?: string }[]): { agent: string } | { href: string } | null {
  const row = groups.find((g) => g.open && g.rows.length)?.rows[0]
  if (row) return { agent: row.id }
  const link = links.find((l) => l.href)
  return link?.href ? { href: link.href } : null
}

// --- Folds and the folded menu, kept in this browser ---

/** The old Hub's key (hub-nav.client.ts): both menus keep one fold state. */
export const MENU_FOLDS_KEY = "ax.hub.agentOpen"
export const MENU_RAIL_KEY = "agentx.hub.shell.rail"

type Store = Pick<Storage, "getItem" | "setItem">
const browserStore = (): Store | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage } catch { return null }
}

export function readMenuFolds(store: Store | null = browserStore()): HaOpen {
  try {
    const v = JSON.parse(store?.getItem(MENU_FOLDS_KEY) || "{}")
    return v && typeof v === "object" && !Array.isArray(v) ? v as HaOpen : {}
  } catch { return {} }
}

export function saveMenuFolds(open: HaOpen, store: Store | null = browserStore()): void {
  try { store?.setItem(MENU_FOLDS_KEY, JSON.stringify(open)) } catch { /* private mode: kept for this visit */ }
}

// --- The folds under the agents (#2808) ---
//
// Workspace, each saved-menu group (#2149), More and Other pages fold from
// their header, as the Agents groups do, so the menu's end stays in reach.
// Kept next to the Agents folds, under their own key: the old Hub has no
// such groups. Open unless folded: a key is only saved once it is folded.

export const MENU_GROUP_FOLDS_KEY = "agentx.hub.shell.groupFolds"
/** The folded groups: "workspace", "more", "pages" or "group:<saved group id>" → true. */
export type GroupFolds = Record<string, boolean>

export const WORKSPACE_FOLD = "workspace"
export const MORE_FOLD = "more"
export const PAGES_FOLD = "pages"
export const savedGroupFold = (id: string): string => "group:" + id

export function readGroupFolds(store: Store | null = browserStore()): GroupFolds {
  try {
    const v = JSON.parse(store?.getItem(MENU_GROUP_FOLDS_KEY) || "{}")
    if (!v || typeof v !== "object" || Array.isArray(v)) return {}
    const out: GroupFolds = {}
    for (const [k, b] of Object.entries(v)) if (b === true) out[k] = true
    return out
  } catch { return {} }
}

export function saveGroupFolds(folds: GroupFolds, store: Store | null = browserStore()): void {
  try { store?.setItem(MENU_GROUP_FOLDS_KEY, JSON.stringify(folds)) } catch { /* private mode: kept for this visit */ }
}

/** `folds` with group `key` folded (true) or open (false). */
export function setGroupFold(folds: GroupFolds, key: string, folded: boolean): GroupFolds {
  const next = { ...folds }
  if (folded) next[key] = true
  else delete next[key]
  return next
}

/** Is group `key` open? A search opens every group (#2149): it shows every
 *  matching item, folded or not; `searchFolds` are the folds made during
 *  this search, dropped when it changes. */
export function groupOpen(key: string, folds: GroupFolds, searching = false, searchFolds: GroupFolds = {}): boolean {
  return searching ? !searchFolds[key] : !folds[key]
}

/** Workspace's items cut at the saved menu's group headers: the items
 *  before the first header, then each header with the items under it. */
export interface MenuChunk { head?: ShellNavItem; items: ShellNavItem[] }
export function menuChunks(items: readonly ShellNavItem[]): MenuChunk[] {
  const out: MenuChunk[] = []
  for (const it of items) {
    if (it.group) { out.push({ head: it, items: [] }); continue }
    if (!out.length) out.push({ items: [] })
    out[out.length - 1].items.push(it)
  }
  return out
}

export const MENU_SEEN_KEY = "agentx.hub.shell.seen"

/** The agents' last-opened times (MenuSeen). The first read stamps
 *  `since` and keeps it. */
export function readMenuSeen(store: Store | null = browserStore(), now = Date.now()): MenuSeen {
  try {
    const v = JSON.parse(store?.getItem(MENU_SEEN_KEY) || "null")
    if (v && typeof v.since === "number" && v.at && typeof v.at === "object" && !Array.isArray(v.at)) return v as MenuSeen
  } catch { /* unreadable: start again below */ }
  const fresh: MenuSeen = { since: now, at: {} }
  saveMenuSeen(fresh, store)
  return fresh
}

export function saveMenuSeen(seen: MenuSeen, store: Store | null = browserStore()): void {
  try { store?.setItem(MENU_SEEN_KEY, JSON.stringify(seen)) } catch { /* private mode: kept for this visit */ }
}

/** `seen` with agent `id` opened at `now`. */
export function markSeen(seen: MenuSeen, id: string, now = Date.now(), rowAt = 0): MenuSeen {
  // The row's time comes from the daemon's clock: if the browser's runs a
  // little behind, the run just watched would still count as unread.
  return { since: seen.since, at: { ...seen.at, [id]: Math.max(now, rowAt) } }
}

export function readMenuRail(store: Store | null = browserStore()): boolean {
  try { return store?.getItem(MENU_RAIL_KEY) === "1" } catch { return false }
}

export function saveMenuRail(rail: boolean, store: Store | null = browserStore()): void {
  try { store?.setItem(MENU_RAIL_KEY, rail ? "1" : "0") } catch { /* private mode */ }
}
