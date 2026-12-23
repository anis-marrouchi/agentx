// --- The simple shell's side menu, icon rail and phone Sheet (#2101) ---
//
// The approved orca side-menu mock, as the old Hub draws it since #2388
// (hub-nav.ts, hub-agents.ts), for the React shell (#2226 S3):
//
//   AgentX Hub · Collapse          the header; on a phone, the Sheet's X
//   Search agents and pages ⌘K     narrows the menu; Enter opens the first
//   AGENTS                         one list, grouped by state: Needs you,
//                                  Working, Done today, Off today;
//                                  each group folds from its header with its
//                                  count, live ones show 3 then Show all (N)
//   WORKSPACE                      the shell's items (shell.ts), Waiting on
//                                  you with its count; More under it. Once
//                                  the owner saves Settings › Menu (#2149),
//                                  the saved items, in their order, with
//                                  group headers; the pages left out are
//                                  found by search, under Other pages.
//                                  Workspace, each saved group, More and
//                                  Other pages fold from their header with
//                                  their count (#2808); a search shows every
//                                  match, folded or not
//   Settings · Light / dark       pinned at the foot; Light / dark on a
//                                  phone only (it has no status bar)
//
// At 641-1180 px, and when folded on a computer, the menu is a 56 px icon
// rail that still lists every agent (SideRail). At 640 px and below, a top
// bar opens the same menu as a left Sheet (ShellPage.tsx).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import type { HubLayoutView } from "../layout"
import { shellNav, type ShellMenu, type ShellNavItem } from "../shell"
import { shortAgo, type ShellPane, type TasksView } from "../tasks"
import { TasksViewSwitch } from "../pages/ShellTasks"
import { COUNT_WORDS } from "../waiting"
import { AfCount, AfSkeletonRows, Icon, Kbd, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"
import { EngineMark } from "./EngineMark"
import {
  STATE_ICON, WORKER_CAP, WORKER_ICON, downWords, firstHit, haStateWord, markSeen, menuGroups, menuHeader, menuRows, readMenuFolds, readMenuSeen, askWords, rowLine, rowStats, saveMenuFolds, saveMenuSeen,
  moreRuns, workerHref, workerWho, workerWord,
  MORE_FOLD, PAGES_FOLD, WORKSPACE_FOLD, groupOpen, menuChunks, readGroupFolds, saveGroupFolds, savedGroupFold, setGroupFold,
  type GroupFolds, type HaModel, type HaOpen, type HaRow, type HaWorker, type MenuGroup, type MenuSeen,
} from "./menu"

/** The menu item each centre pane belongs to. */
const PANE_OF: Record<string, ShellPane> = { tasks: "tasks", automations: "automations", needs: "waiting", projects: "projects", activity: "activity", mobile: "mobile", workflows: "workflows", org: "org", wiki: "wiki", sessions: "sessions", usage: "usage", ideas: "ideas", queue: "queue", talks: "talks" }

/** Is this item the one in view: the page's item outside the shell, else the pane's. */
function isOn(id: string, pane: ShellPane, current?: string): boolean {
  if (current !== undefined) return id === current
  return PANE_OF[id] !== undefined && PANE_OF[id] === pane
}

const ring = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
/** A Workspace row. The old Hub's CSS sets `a { font-weight: 600 }`: rows say their weight. */
const itemCls = "flex h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-[13.5px] font-normal pointer-coarse:h-11 cursor-pointer " + ring
const itemIdle = "text-(--ax-text-2) hover:bg-(--ax-surface-2) hover:text-foreground"
const itemOn = "bg-accent font-medium text-foreground"

export interface SideMenuProps {
  view: HubLayoutView
  owner: boolean
  /** The agent rows (/api/admin/hub/agents); undefined while loading. */
  model?: HaModel
  /** How many things wait on the owner (Waiting on you's count). */
  needs?: number
  /** How many ideas are open (the Ideas item's count, #2156). */
  ideas?: number
  /** How many sensor incidents are open (the Queue item's count, #3177). */
  incidents?: number
  agent?: string
  onAgent?: (id: string) => void
  /** Called after a pick, so the phone sheet closes. */
  onDone?: () => void
  /** What the centre shows; its item is marked in the menu when open. */
  pane?: ShellPane
  /** List or Kanban, switched at the foot of the menu while Tasks is open. */
  tasksView?: TasksView
  onTasksView?: (v: TasksView) => void
  /** The header's button: Collapse on a computer. The Sheet brings its own X. */
  action?: ReactNode
  /** Bumped by ⌘K: each new value puts the cursor in the search box. */
  focusSearch?: number
  /** The Hub's saved menu (#2149, owner only); without it, the default list. */
  menu?: ShellMenu
  /** Where the Hub item opens (shell.ts hubFeedHref); the old feed without it. */
  hubHref?: string
  /** The item of the page in view, outside the shell (#2593, shellItemFor):
   *  marked instead of the pane's. */
  current?: string
  /** The "On this Mac" group (#2109, LocalSessions.tsx), drawn under the
   *  agents; it gets the search box's words to filter its rows. */
  local?: (needle: string, onDone?: () => void) => ReactNode
}

function GroupLabel({ children }: { children: ReactNode }) {
  return <p className="px-2 pt-1 pb-1.5 text-[11px] font-medium uppercase tracking-[.06em] text-muted-foreground">{children}</p>
}

/** A group label that folds its group (#2808): GroupLabel's words, with
 *  the Agents groups' chevron before them and the item count after. A
 *  button, so Enter and Space fold it too. */
function FoldLabel({ id, label, count, open, onFold }: { id: string; label: string; count: number; open: boolean; onFold: () => void }) {
  return (
    <button
      type="button" data-shell-fold={id} aria-expanded={open} onClick={onFold}
      className={cn("flex w-full items-center gap-1.5 rounded-sm px-2 pt-1 pb-1.5 text-left text-[11px] font-medium uppercase tracking-[.06em] text-muted-foreground hover:bg-(--ax-surface-2) hover:text-foreground cursor-pointer", ring)}
    >
      <Icon name="chevron-right" className={cn("size-3 transition-transform duration-150 ease-out motion-reduce:transition-none", open && "rotate-90")} />
      <span className="flex-1 truncate">{label}</span>
      <span className="font-normal tracking-normal tabular-nums">{count}</span>
    </button>
  )
}

/** The Agents header count (#2101 R1): need you / unread / working, on its
 *  own quiet line under Agents so two-digit counts fit the 280 px menu. */
function AgentsHeader({ needs, unread, working }: { needs: number; unread: number; working: number }) {
  const label = needs + " need you, " + unread + " unread, " + working + " working"
  return (
    <p data-shell="agents-count" aria-label={label} title={COUNT_WORDS.needs + " " + COUNT_WORDS.unread + " " + COUNT_WORDS.working} className="-mt-1 truncate px-2 pb-1.5 text-[11px] tabular-nums text-muted-foreground">
      <span className={needs ? "text-foreground" : undefined}>{needs} need you</span>
      <span aria-hidden="true"> · </span>{unread} unread<span aria-hidden="true"> · </span>{working} working
    </p>
  )
}

/** An item's count: what waits on you and the open incidents (warn), the open ideas (quiet). */
type ItemCount = { n: number; tone?: "warn"; label: string }

function MenuLink({ item, onOpen, active, count }: { item: ShellNavItem; onOpen?: () => void; active?: boolean; count?: ItemCount }) {
  return (
    <a
      href={item.href} data-shell-item={item.id} onClick={onOpen} aria-current={active ? "page" : undefined} className={cn(itemCls, active ? itemOn : itemIdle)}
      {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      <Icon name={item.icon} />
      <span className="flex-1 truncate">{item.label}</span>
      {count?.n ? <AfCount n={count.n} tone={count.tone} label={count.label} /> : null}
    </a>
  )
}

/** A state's lucide icon, coloured for the state only (orca-design C6). */
export function StateIcon({ state, className }: { state: HaRow["state"]; className?: string }) {
  return (
    <Icon
      name={STATE_ICON[state]}
      className={cn("size-3.5", {
        needs: "text-warn-ink", failed: "text-err-ink", done: "text-ok-ink", idle: "text-muted-foreground opacity-60",
        working: "text-(--ax-text-2) animate-spin [animation-duration:1s] motion-reduce:animate-none",
      }[state], className)}
    />
  )
}

/** An agent's face, as the old Hub draws it (#2388 .ha__face): its
 *  initials on a neutral square, the state icon at its corner on the rail. */
export function AgentFace({ r, rail }: { r: HaRow; rail?: boolean }) {
  return (
    <span
      aria-hidden="true" data-slot="agent-face"
      className={cn(
        "relative grid shrink-0 place-items-center rounded-sm border border-border bg-card font-semibold tracking-[.02em] text-(--ax-text-2)",
        rail ? "size-8 text-[11px]" : "size-7 text-[10.5px]",
      )}
    >
      {r.face}
      {rail ? <span className="absolute -right-1 -bottom-1 rounded-full bg-background p-px"><StateIcon state={r.state} className="size-3" /></span> : null}
    </span>
  )
}

/** One agent: its face, name, numbers and age, then the state icon and
 *  what it is doing. Selecting it opens its chat in the centre. */
function AgentRow({ r, current, owner, onPick }: { r: HaRow; current: boolean; owner: boolean; onPick: () => void }) {
  const word = haStateWord(r.state)
  // A Needs you row says its numbers in words (#2505): "4 for you" and
  // "asked 40m"; its run numbers and age are left out.
  const ask = askWords(r)
  const stats = ask.count ? "" : rowStats(r)
  return (
    <div data-slot="menu-agent" data-state={r.state} className={cn("flex min-h-11 items-center rounded-sm pointer-coarse:min-h-12", current ? "bg-accent" : "hover:bg-(--ax-surface-2)")}>
      <button type="button" data-shell-agent={r.id} aria-pressed={current} onClick={onPick} className={cn("flex min-w-0 flex-1 items-center gap-2.5 rounded-sm px-2 py-1.5 text-left font-normal cursor-pointer", ring)}>
        <AgentFace r={r} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate text-[13px] font-semibold text-foreground" title={r.name !== r.id ? r.id : undefined}>{r.name}</span>
            {stats ? (
              <span className="inline-flex shrink-0 items-center gap-[7px] text-[11px] tabular-nums text-muted-foreground max-[640px]:hidden" title={stats}>
                {r.runs ? <span className="inline-flex items-center gap-0.5" title={r.runs + " running now"}><Icon name="activity" className="size-3" />{r.runs}</span> : null}
                {r.today ? <span className="inline-flex items-center gap-0.5" title={r.today + (r.today === 1 ? " run" : " runs") + " today"}><Icon name="history" className="size-3" />{r.today}</span> : null}
                <span className="sr-only">{stats}</span>
              </span>
            ) : null}
            {!ask.count && r.ageMs >= 0 ? (
              <time dateTime={r.at ? new Date(r.at).toISOString() : undefined} title={r.at ? new Date(r.at).toLocaleString() : undefined} className="ml-auto shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
                {shortAgo(Date.now() - r.ageMs)}
              </time>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-(--ax-text-2)">
            <StateIcon state={r.state} />
            <span className="truncate">{rowLine(r, word)}</span>
          </span>
          {ask.since ? <span data-slot="menu-since" className="truncate text-[11.5px] tabular-nums text-muted-foreground">{ask.since}</span> : null}
        </span>
        <span className="sr-only"> ({word})</span>
      </button>
      <EngineMark r={r} owner={owner} onChat={onPick} />
      {r.unread ? (
        <span className="mr-2 shrink-0" data-slot="menu-for-you" title={ask.count || r.unread + (r.unread === 1 ? " question" : " questions") + " for you"}>
          {ask.count
            ? <span data-slot="af-count" className="ax-af-count whitespace-nowrap" style={{ fontFamily: "inherit" }} data-n={r.unread} data-tone="warn">{ask.count}</span>
            : <AfCount n={r.unread} tone="warn" label={r.unread + (r.unread === 1 ? " question" : " questions") + " for you"} />}
        </span>
      ) : null}
    </div>
  )
}

/** The workers a working agent's runs set going (#2145), under its row and
 *  lined up with its text: each says its state, who, what and how long,
 *  and opens its run. The first WORKER_CAP, then a count that opens
 *  Sessions, where the live tree lists them all. */
function AgentWorkers({ r }: { r: HaRow }) {
  const all = r.workers ?? []
  if (!all.length) return null
  const rest = all.length - WORKER_CAP
  return (
    <ul data-slot="menu-workers" aria-label={"Workers " + r.name + " started"} className="mb-0.5 flex flex-col pl-[46px]">
      {all.slice(0, WORKER_CAP).map((w) => <AgentWorker key={w.key} w={w} nodeUrl={r.nodeUrl} />)}
      {rest > 0 ? (
        <li><a href="#page=home&pane=sessions" className={cn("block rounded-sm px-1.5 py-1 text-[11.5px] font-normal text-muted-foreground hover:bg-(--ax-surface-2) hover:text-foreground", ring)}>{rest} more in Sessions</a></li>
      ) : null}
    </ul>
  )
}

/** A working agent's other runs (#3118): the row names and opens its newest
 *  run, each of the others has a line of its own here, lined up with the
 *  workers, and opens that run. The first WORKER_CAP, then a count that
 *  opens Sessions, as the workers (docs/dashboard/hub.md, Working). */
function AgentRuns({ r }: { r: HaRow }) {
  const all = moreRuns(r)
  if (!all.length) return null
  const runs = all.slice(0, WORKER_CAP)
  const rest = all.length - runs.length
  const cls = "flex min-h-7 items-center gap-1.5 rounded-sm px-1.5 text-xs font-normal text-(--ax-text-2) hover:bg-(--ax-surface-2) hover:text-foreground pointer-coarse:min-h-11"
  return (
    <ul data-slot="menu-runs" aria-label={"Other runs of " + r.name} className="mb-0.5 flex flex-col pl-[46px]">
      {runs.map((x) => (
        <li key={x.taskId} data-slot="menu-run" title={(x.channel ? x.channel + ": " : "") + x.line}>
          <a href={x.href} className={cn(cls, ring)}>
            <StateIcon state="working" className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {x.channel ? <span className="font-medium text-foreground">{x.channel}</span> : null}
              {x.channel ? <span aria-hidden="true"> · </span> : null}
              {x.line}
            </span>
            <span className="sr-only"> (Working)</span>
          </a>
        </li>
      ))}
      {rest > 0 ? (
        <li><a href="#page=home&pane=sessions" className={cn("block rounded-sm px-1.5 py-1 text-[11.5px] font-normal text-muted-foreground hover:bg-(--ax-surface-2) hover:text-foreground", ring)}>{rest} more {rest === 1 ? "run" : "runs"} in Sessions</a></li>
      ) : null}
    </ul>
  )
}

function AgentWorker({ w, nodeUrl }: { w: HaWorker; nodeUrl: string }) {
  const word = workerWord(w.state)
  const who = workerWho(w)
  const href = workerHref(w, nodeUrl)
  const inner = (
    <>
      <Icon
        name={WORKER_ICON[w.state]}
        className={cn("size-3.5 shrink-0", {
          working: "text-(--ax-text-2) animate-spin [animation-duration:1s] motion-reduce:animate-none",
          done: "text-ok-ink", failed: "text-err-ink", waiting: "text-muted-foreground",
        }[w.state])}
      />
      <span className="min-w-0 flex-1 truncate">
        {who ? <span className="font-medium text-foreground">{who}</span> : null}
        {who ? <span aria-hidden="true"> · </span> : null}
        {w.title}
      </span>
      <span className="sr-only"> ({word})</span>
      <time dateTime={new Date(Date.now() - w.ageMs).toISOString()} className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{shortAgo(Date.now() - w.ageMs)}</time>
    </>
  )
  const cls = "flex min-h-7 items-center gap-1.5 rounded-sm px-1.5 text-xs font-normal text-(--ax-text-2) pointer-coarse:min-h-11"
  return (
    <li data-slot="menu-worker" data-state={w.state} title={(who ? who + ", " : "") + word.toLowerCase() + ": " + w.title}>
      {href ? <a href={href} className={cn(cls, "hover:bg-(--ax-surface-2) hover:text-foreground", ring)}>{inner}</a> : <div className={cls}>{inner}</div>}
    </li>
  )
}

/** A group: chevron, title and count, then its rows and Show all (N). */
function AgentGroup({ g, agent, owner, onPick, onFold, onMore }: { g: MenuGroup; agent?: string; owner: boolean; onPick: (id: string) => void; onFold: () => void; onMore: () => void }) {
  return (
    <section data-shell-group={g.id} aria-label={g.label}>
      <button type="button" aria-expanded={g.open} onClick={onFold} className={cn("mt-1.5 mb-0.5 flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-left text-[13px] font-medium text-foreground hover:bg-(--ax-surface-2) cursor-pointer", ring)}>
        <Icon name="chevron-right" className={cn("size-3.5 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none", g.open && "rotate-90")} />
        <span className="flex-1">{g.label}</span>
        <span className="text-xs font-normal tabular-nums text-muted-foreground">{g.count}</span>
      </button>
      {g.open ? (
        <>
          {g.rows.map((r) => (
            <div key={r.id} className="contents">
              <AgentRow r={r} current={r.id === agent} owner={owner} onPick={() => onPick(r.id)} />
              {r.state === "working" ? <><AgentRuns r={r} /><AgentWorkers r={r} /></> : null}
            </div>
          ))}
          {g.more ? (
            <button type="button" aria-expanded={!g.capped} onClick={onMore} className={cn("mb-1 block w-full rounded-sm py-1 pr-2 pl-[46px] text-left text-[12.5px] text-muted-foreground hover:bg-(--ax-surface-2) hover:text-foreground cursor-pointer", ring)}>
              {g.capped ? `Show all (${g.total})` : "Show fewer"}
            </button>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

function flipTheme() {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark"
  document.documentElement.setAttribute("data-theme", next)
  try { localStorage.setItem("ax-theme", next) } catch { /* private window */ }
}

/** The full side menu: header, search, the agents by state, Workspace,
 *  More (the items switched on in Settings › Layout) and the foot. */
export function SideMenu({ view, owner, model, needs, ideas, incidents, agent, onAgent, onDone, pane = "chat", tasksView = "list", onTasksView, action, focusSearch, menu, hubHref, current, local }: SideMenuProps) {
  const [q, setQ] = useState("")
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { if (focusSearch) { box.current?.focus(); box.current?.select() } }, [focusSearch])
  const [folds, setFolds] = useState<HaOpen>(() => readMenuFolds())
  const setFold = (k: keyof HaOpen, v: boolean) => setFolds((o) => { const n = { ...o, [k]: v }; saveMenuFolds(n); return n })
  const nav = shellNav(view, { owner, menu, hubHref })
  const needle = q.trim().toLowerCase()
  const hit = (label: string) => !needle || label.toLowerCase().includes(needle)
  const groups = model ? menuGroups(model, folds, needle, needs) : []
  // Search is the box; Agents is the list above Workspace. A search shows
  // no group headers (#2149): only the items that match.
  const workspace = nav.main.filter((i) => i.id !== "search" && i.id !== "agents" && (needle ? !i.group && hit(i.label) : true))
  const more = nav.more.filter((i) => hit(i.label))
  // The pages the saved menu leaves out show only while searching.
  const pages = needle ? nav.hidden.filter((i) => hit(i.label)) : []
  // Workspace, its saved groups, More and Other pages fold (#2808). A
  // search shows every match, folded or not; a fold made while searching
  // lasts for that search only.
  const [groupFolds, setGroupFolds] = useState<GroupFolds>(() => readGroupFolds())
  const [searchFolds, setSearchFolds] = useState<{ needle: string; folds: GroupFolds }>({ needle: "", folds: {} })
  const liveSearchFolds = searchFolds.needle === needle ? searchFolds.folds : {}
  const open = (key: string) => groupOpen(key, groupFolds, !!needle, liveSearchFolds)
  const toggle = (key: string) => {
    const folded = open(key)
    if (needle) { setSearchFolds({ needle, folds: setGroupFold(liveSearchFolds, key, folded) }); return }
    setGroupFolds((f) => { const n = setGroupFold(f, key, folded); saveGroupFolds(n); return n })
  }
  const links = (items: readonly { group?: boolean }[]) => items.filter((i) => !i.group).length
  // R1: an agent counts as read once it is open in the centre, and stays
  // read while it is open (its run can end while you watch).
  const [seen, setSeen] = useState<MenuSeen>(() => readMenuSeen())
  const viewing = pane === "chat" ? agent : undefined
  useEffect(() => {
    if (!viewing) return
    const rowAt = model?.rows.find((r) => r.id === viewing)?.at ?? 0
    setSeen((s) => { const n = markSeen(s, viewing, Date.now(), rowAt); saveMenuSeen(n); return n })
  }, [viewing, model])
  const head = model && !needle ? menuHeader(model, seen, needs) : null
  const pick = (id: string) => { onAgent?.(id); onDone?.() }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && q) { e.stopPropagation(); setQ(""); return }
    if (e.key !== "Enter") return
    e.preventDefault()
    // As with the agents, a folded group's items are not what Enter opens.
    const shown = [...(open(WORKSPACE_FOLD) ? workspace : []), ...(open(MORE_FOLD) ? more : []), ...(open(PAGES_FOLD) ? pages : [])]
    const hit = firstHit(onAgent ? groups : [], shown)
    if (!hit) return
    if ("agent" in hit) { pick(hit.agent); return }
    location.href = hit.href
    onDone?.()
  }
  const down = downWords(model?.down)
  const countOf = (id: string): ItemCount | undefined =>
    id === "needs" && needs ? { n: needs, tone: "warn", label: needs + (needs === 1 ? " thing waits" : " things wait") + " on you" }
      : id === "ideas" && ideas ? { n: ideas, label: ideas + (ideas === 1 ? " open idea" : " open ideas") }
        : id === "queue" && incidents ? { n: incidents, tone: "warn", label: incidents + (incidents === 1 ? " open incident" : " open incidents") }
          : undefined
  return (
    <nav aria-label="Side menu" data-shell="menu" className="flex h-full min-h-0 flex-col px-4 pt-3 pb-0">
      <div className="mb-2 flex min-h-9 items-center gap-1 pr-10 has-[[data-slot=menu-action]]:pr-0">
        <a href="/hub" className="flex-1 px-1.5 text-base font-semibold tracking-[-.01em] text-foreground">
          AgentX<small className="ml-1 text-[13px] font-normal text-muted-foreground">Hub</small>
        </a>
        {action}
      </div>
      <label data-shell-item="search" className="mb-3 flex h-8 shrink-0 items-center gap-2 rounded-sm border border-border bg-background pr-1.5 pl-2.5 text-muted-foreground focus-within:ring-2 focus-within:ring-ring">
        <Icon name="search" />
        <input
          ref={box} type="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey}
          placeholder="Search agents and pages" aria-label="Search agents and pages"
          className="min-w-0 flex-1 appearance-none border-0 bg-transparent p-0 text-base text-foreground shadow-none outline-none placeholder:text-muted-foreground focus:shadow-none focus:outline-none min-[641px]:text-[13px] [&::-webkit-search-cancel-button]:hidden"
        />
        <Kbd className="hidden min-[641px]:inline-flex">⌘K</Kbd>
      </label>
      <div className="-mx-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-3">
        <section aria-label="Agents, by what they are doing" data-shell-item="agents">
          <GroupLabel>Agents</GroupLabel>
          {head ? <AgentsHeader {...head} /> : null}
          {down ? (
            <p role="status" className="mb-2 flex gap-2 rounded-sm border border-border px-2.5 py-2 text-xs leading-[1.45] text-(--ax-text-2)">
              <Icon name="unplug" className="mt-0.5 size-3.5 text-muted-foreground" />
              <span>{down} <a href="#page=home&pane=sessions" className="font-normal text-foreground underline underline-offset-2">Open Sessions</a></span>
            </p>
          ) : null}
          {!model ? <AfSkeletonRows /> : groups.length ? groups.map((g) => (
            <AgentGroup
              key={g.id} g={g} agent={pane === "chat" ? agent : undefined} owner={owner} onPick={pick}
              onFold={() => setFold(g.fold, !g.open)} onMore={() => { if (g.more) setFold(g.more, g.capped) }}
            />
          )) : needle ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">No agent matches.</p>
          ) : (
            <div className="flex flex-col items-start gap-1 px-2 py-2 text-[13px]">
              <strong className="font-medium">No agents yet.</strong>
              <span className="text-xs text-muted-foreground">An agent answers your messages and runs your work.</span>
              <a href="#page=agents" className="mt-1 text-[13px] font-normal text-link hover:underline">Set up an agent</a>
            </div>
          )}
        </section>
        {local?.(needle, onDone)}
        {workspace.length ? (
          <section aria-label="Workspace" data-shell-group="workspace" className="mt-3.5 border-t border-border pt-3.5">
            <FoldLabel id={WORKSPACE_FOLD} label="Workspace" count={links(workspace)} open={open(WORKSPACE_FOLD)} onFold={() => toggle(WORKSPACE_FOLD)} />
            {open(WORKSPACE_FOLD) ? (
              <div className="flex flex-col gap-px">
                {menuChunks(workspace).map((chunk, n) => {
                  const rows = chunk.items.map((item) => (
                    <MenuLink key={item.id} item={item} onOpen={onDone} active={isOn(item.id, pane, current)} count={countOf(item.id)} />
                  ))
                  if (!chunk.head) return <div key={"top-" + n} className="contents">{rows}</div>
                  const key = savedGroupFold(chunk.head.id)
                  return (
                    <div key={chunk.head.id} className="contents">
                      <div data-shell-menu-group={chunk.head.id} className="mt-2">
                        <FoldLabel id={key} label={chunk.head.label} count={chunk.items.length} open={open(key)} onFold={() => toggle(key)} />
                      </div>
                      {open(key) ? rows : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
          </section>
        ) : null}
        {more.length ? (
          <section aria-label="More" data-shell-group="more" className="mt-3.5">
            <FoldLabel id={MORE_FOLD} label="More" count={more.length} open={open(MORE_FOLD)} onFold={() => toggle(MORE_FOLD)} />
            {open(MORE_FOLD) ? <div className="flex flex-col gap-px">{more.map((item) => <MenuLink key={item.id} item={item} onOpen={onDone} active={isOn(item.id, pane, current)} />)}</div> : null}
          </section>
        ) : null}
        {pages.length ? (
          <section aria-label="Other pages" data-shell-group="pages" className="mt-3.5">
            <FoldLabel id={PAGES_FOLD} label="Other pages" count={pages.length} open={open(PAGES_FOLD)} onFold={() => toggle(PAGES_FOLD)} />
            {open(PAGES_FOLD) ? <div className="flex flex-col gap-px">{pages.map((item) => <MenuLink key={item.id} item={item} onOpen={onDone} />)}</div> : null}
          </section>
        ) : null}
      </div>
      {pane === "tasks" && onTasksView ? (
        <div className="-mx-4 border-t border-border px-5 py-2">
          <TasksViewSwitch view={tasksView} onView={onTasksView} />
        </div>
      ) : null}
      <div className="-mx-4 flex flex-col gap-px border-t border-border px-4 pt-2 pb-3">
        {nav.foot.map((item) => <MenuLink key={item.id} item={item} onOpen={onDone} active={isOn(item.id, pane, current)} />)}
        <button type="button" data-shell-item="theme" onClick={flipTheme} className={cn(itemCls, itemIdle, "min-[641px]:hidden")}>
          <Icon name="sun-moon" />
          <span>Light / dark</span>
        </button>
      </div>
    </nav>
  )
}

/** An icon button of the rail, named by its tooltip (orca-design C14). */
function RailTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

const railBtn = "relative grid size-9 place-items-center rounded-sm text-(--ax-text-2) hover:bg-(--ax-surface-2) hover:text-foreground cursor-pointer " + ring

export interface SideRailProps extends Pick<SideMenuProps, "view" | "owner" | "model" | "needs" | "incidents" | "agent" | "onAgent" | "pane" | "menu" | "hubHref" | "current"> {
  /** Opens the full menu: unfolds it on a computer, as a Sheet below 1181 px. */
  onExpand: () => void
  /** Opens the full menu with the cursor in its search box (⌘K). */
  onSearch: () => void
}

/** The 56 px icon rail (641-1180 px, and the folded menu): every agent as
 *  its face with its state icon, in the menu's groups and order with a
 *  hairline between them, then Workspace's icons and Settings. Names,
 *  states and lines are in the tooltips. */
export function SideRail({ view, owner, model, needs, incidents, agent, onAgent, pane = "chat", onExpand, onSearch, menu, hubHref, current }: SideRailProps) {
  const nav = shellNav(view, { owner, menu, hubHref })
  const rows = model ? menuRows(model) : []
  // The rail has no room for group headers: their items follow each other.
  const workspace = [...nav.main.filter((i) => i.id !== "search" && i.id !== "agents" && !i.group), ...nav.more]
  return (
    <nav aria-label="Side menu" data-shell="rail" className="flex h-full min-h-0 flex-col items-center py-2.5">
      <RailTip label="Expand menu (⌘B)">
        <button type="button" aria-label="Expand menu" aria-expanded={false} onClick={onExpand} className={railBtn}><Icon name="panel-left" /></button>
      </RailTip>
      <RailTip label="Search agents and pages (⌘K)">
        <button type="button" aria-label="Search agents and pages" onClick={onSearch} className={cn(railBtn, "mt-1.5 mb-2 border border-border bg-background")}><Icon name="search" /></button>
      </RailTip>
      <div role="group" aria-label="Agents" className="flex min-h-0 w-full flex-1 flex-col items-center gap-0.5 overflow-x-hidden overflow-y-auto">
        {!model ? <AfSkeletonRows rows={3} /> : rows.map((r, i) => {
          const word = haStateWord(r.state)
          const sep = i > 0 && r.state !== rows[i - 1].state && !(r.state === "failed" && rows[i - 1].state === "needs")
          const picked = pane === "chat" && r.id === agent
          return (
            <div key={r.id} className="contents">
              {sep ? <hr className="my-1 w-6 border-border" /> : null}
              <RailTip label={r.name + " · " + word + (r.line ? ": " + r.line : "")}>
                <button
                  type="button" data-shell-rail-agent={r.id} aria-pressed={picked} aria-label={r.name + ", " + word}
                  onClick={() => onAgent?.(r.id)}
                  className={cn("relative grid size-10 shrink-0 place-items-center rounded-sm cursor-pointer", ring, picked ? "bg-accent" : "hover:bg-(--ax-surface-2)")}
                >
                  <AgentFace r={r} rail />
                </button>
              </RailTip>
            </div>
          )
        })}
        <div className="mt-2 flex w-full flex-col items-center gap-0.5 border-t border-border pt-2">
          {workspace.map((item) => {
            const active = isOn(item.id, pane, current)
            const n = item.id === "needs" ? needs ?? 0 : item.id === "queue" ? incidents ?? 0 : 0
            return (
              <RailTip key={item.id} label={item.label}>
                <a
                  href={item.href} data-shell-item={item.id} aria-label={item.label} aria-current={active ? "page" : undefined} className={cn(railBtn, "font-normal", active && "bg-accent text-foreground")}
                  {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                >
                  <Icon name={item.icon} />
                  {n ? <span className="absolute -top-0.5 -right-1"><AfCount n={n} tone="warn" /></span> : null}
                </a>
              </RailTip>
            )
          })}
        </div>
      </div>
      {nav.foot.map((item) => (
        <RailTip key={item.id} label={item.label}>
          <a href={item.href} data-shell-item={item.id} aria-label={item.label} className={cn(railBtn, "mt-2 font-normal")}><Icon name={item.icon} /></a>
        </RailTip>
      ))}
    </nav>
  )
}
