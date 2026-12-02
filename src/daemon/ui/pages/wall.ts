// --- Wall page (#1180) ---
//
// The Wall is the main dashboard view: each request is a post, and the
// runs, hand-offs and plan steps recorded against it are its thread.
// Selecting a post opens it on its own, with its thread, as on X; the nav's
// Agents opens a page of its own, with a count (#1316). Running now is
// gone (#2101 R1): the side menu is the one live list.
// Org draws the org chart from the top down (#1419, wall-org.client.ts).
// Workflows lists every workflow with its runs and state (#1445,
// wall-workflows.client.ts).
//
// Reads records the daemon already keeps (requests, plan events, task
// traces, the live fleet snapshot). It writes only when the owner does:
// a post, a comment, a call, a Space, an answer on Needs you (#1440), a
// chat message (#1528, wall-chat.client.ts), or,
// owner-only where a classic page wrote (#1449), Settings (#1428), drawn
// only when `owner` is set (wall-settings.client.ts).
//
// It reads like a social feed (#1207): each post carries its agent's
// avatar, name and @handle, with an action row under it; tapping an agent
// shows its profile over its own posts.
//
// It is its own space (#1242), as the wiki is: its own document and look
// (wall-space.ts), no dashboard top bar. The dashboard links here, and the
// Wall links back to the dashboard and every classic page.
//
// The HTML is a skeleton; WALL_PAGE_SCRIPT paints it from
// /api/admin/wall?peer=fleet, /api/live and /api/workflows/runs.

import type { TopbarPeer } from ".."
import { WALL_PAGE_SCRIPT } from "./wall.client"
import { renderWallDocument } from "./wall-space"
import { CRON_VALUE_CSS, CRON_VALUE_SCRIPT } from "../cron-value"
import { WALL_REVIEWS_CSS } from "./wall-reviews.client"
import { WALL_EVENTS_CSS } from "./wall-events.client"
import { WALL_DECIDE_CSS } from "./wall-decide.client"
import { WALL_COST_CSS } from "./wall-cost.client"
import { WALL_ORG_CSS } from "./wall-org.client"
import { WALL_PEOPLE_CSS } from "./wall-people.client"
import { WALL_WORKFLOWS_CSS } from "./wall-workflows.client"
import { WALL_EDITOR_CSS } from "./wall-editor.client"
import { assetUrl } from "../asset-url"
import { HUB_REACT_ROOT, hubReactHead } from "../hub-react"
import { hubReactPageIds } from "../../../hub/pages"
import { SETTINGS_PAGE, newSettingsHref } from "../../../hub/settings/old-sections"
import { WALL_PAGES_CSS } from "./wall-pages.client"
import { WALL_LIVE_CSS } from "./wall-live.client"
import { WALL_PICTURES_CSS } from "./wall-pictures.client"
import { WALL_TASK_CSS } from "./wall-task.client"
import { WALL_SETTINGS_CSS } from "./wall-settings.client"
import { AGENT_TEMPLATES_CSS } from "./wall-agent-templates"
import { WALL_ACTIVITY_CSS } from "./wall-activity.client"
import { WALL_BUILD_CSS } from "./wall-build.client"
import { WALL_DIFF_CSS } from "./wall-diff.client"
import { WALL_NUMBERS_CSS } from "./wall-numbers.client"
import { WALL_JOBLEDGER_CSS } from "./wall-jobledger.client"
import { WALL_AGENTS_CSS } from "./wall-agents.client"
import { injectFns } from "../inject"
import { taskEarlyRead, taskEarlyStart } from "../../../hub/task/early"
import { hubIcon } from "./hub-lucide"
import { WALL_FEED_CSS } from "./wall-feed.client"
import { WALL_POST_CSS } from "./wall-post.client"
import { HUB_NAME, HUB_PATH } from "../hub-name"
import { WALL_CONTEXT_CSS, wallContextHtml } from "./wall-context.client"
import { WALL_FILES_CSS } from "./wall-files"
import { WALL_CHAT_CSS, WALL_CHAT_SCRIPT, wallChatButtonHtml, wallChatPanelHtml } from "./wall-chat.client"
import { HUB_CHEVRON_MASK, HUB_FOLD_CHEVRON, HUB_NAV_CSS, hubAgentsNavHtml, hubMenuButtonHtml, hubMobilePageHtml, hubNavFootHtml, hubRailOpenHtml, hubSearchButtonHtml, hubSheetCloseHtml, hubSwitcherHtml } from "./hub-nav"
import { HUB_OPERATIONS_CSS, hubOperationsPageHtml } from "./hub-operations"
import { HUB_STATUS_CSS, HUB_STATUS_HTML } from "./hub-status"
import { HUB_PANELS_CSS, HUB_PANELS_FNS, HUB_PANELS_SCRIPT, hubHistoryHtml, hubNavFoldHtml, hubPanelGripHtml, hubPanelReopenHtml } from "./hub-panels"
import { HUB_FOLDS_CSS, HUB_FOLDS_FNS, HUB_FOLDS_SCRIPT } from "./hub-folds"
import { HUB_USAGE_CSS } from "./hub-status-usage"
import { HUB_LAYOUT_CSS, hubLayoutBoot } from "./hub-layout"
import { resolveHubLayout, type HubLayoutView } from "../../../hub/layout"

// The Task page's read, sent before the old Hub script's own reads so it does
// not wait behind them on the browser's six requests (req-01M8CTCW, early.ts).
const TASK_EARLY_SCRIPT = `<script>${injectFns({ taskEarlyRead, taskEarlyStart })}taskEarlyStart(window);</script>`

export interface WallPageOpts {
  peers?: TopbarPeer[]
  currentPeerId?: string
  localToken?: string
  /** The viewer is the owner: draw Settings (#1428). Off, the page has no
   *  Settings entry, section or script config at all. */
  owner?: boolean
  /** config.business.enabled: Settings lists the Business section. */
  business?: boolean
  /** dashboard.token is set, so a viewer who is not the owner can sign in
   *  (/login). Without one there is no sign-in: "Settings are for the
   *  owner" says to use the machine that serves the Hub instead. */
  signIn?: boolean
  /** The React Hub (#2218): on for this load, and the pages sent back to
   *  the old code. Off or missing: the page is exactly the old Hub. */
  hub?: { react: boolean; legacyPages?: readonly string[]; layout?: HubLayoutView }
}

/** The classic pages, one tap from the Wall (#1180 items 1, 23, 27). */
export const WALL_CLASSIC_LINKS: Array<[string, string]> = [
  ["Operations", "#page=operations"], ["Monitor", "/monitor"],
  ["Org", "/org"], ["Activity", "/activity"], ["Workflows", "/workflows"],
]

/** The status tabs over the feed and the list (#1355): filter value, label. */
export const WALL_STATUS_TABS: Array<[string, string]> = [
  ["open", "Open"], ["in_progress", "Working"], ["waiting", "Waiting"], ["failed", "Failed"], ["done", "Done"], ["", "All"],
]

/** Where the Wall's "Dashboard" link goes: the Hub's own Operations page
 *  (#2101 R8, hub-operations.ts), not the separate /mesh page with its old
 *  top bar and menu. */
export const WALL_DASHBOARD_HREF = "#page=operations"

/** Wall Live, where /live redirects (#1439). */
export const WALL_LIVE_HREF = `${HUB_PATH}#page=live`

const NAV_ICON = {
  wall: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z"/></svg>',
  needs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/></svg>',
  live: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
  agents: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="7" width="14" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9.5 16h5"/></svg>',
  people: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0"/><path d="M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/></svg>',
  org: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/></svg>',
  workflows: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="12" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8.5 6H12a3 3 0 0 1 3 3v1M8.5 18H12a3 3 0 0 0 3-3v-1"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
  projects: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h7l2 2h9v10H3z"/></svg>',
  jobs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  reviews: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H8l-4 4z"/><path d="M8 10l2.5 2.5L16 8"/></svg>',
  events: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10v4h3l6 4V6L7 10z"/><path d="M17 9a4 4 0 0 1 0 6M19.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h9M4 18h6"/><circle cx="18" cy="16" r="3.5"/><path d="M18 14.5V16l1 .8"/></svg>',
  failures: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/></svg>',
  cost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v2M12 16v2"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>',
  space: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="2"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8"/></svg>',
  numbers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="m7 15 4-5 3 3 5-7"/></svg>',
  jobledger: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17M11 6h10M11 12h10M11 18h10"/></svg>',
  ideas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6M10 22h4"/></svg>',
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>',
}

type NavIcon = keyof typeof NAV_ICON

/** One nav destination: data-nav key, label, link, icon, count id, tooltip. */
/** hidden: drawn hidden; the page script shows it once it has something
 *  to show (Numbers, #1826: only once a machine has a number). */
/** ownerOnly: only the owner's nav and menu list it (Ideas, #2156). */
interface NavItem { key: string; label: string; href: string; icon: NavIcon; count?: string; title?: string; hidden?: boolean; ownerOnly?: boolean }

/**
 * The nav, grouped (#1451 frame 0): one list for the left nav and the
 * phone's More sheet. Settings is the owner's only (#1428):
 * wallNavGroups() drops it for anyone else.
 */
export const WALL_NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  { label: "", items: [
    { key: "wall", label: HUB_NAME, href: "#status=open&amp;view=feed", icon: "wall", count: "nav-n-wall" },
    { key: "needs", label: "Waiting on you", href: "#status=open&amp;view=decide", icon: "needs", count: "nav-n-needs" },
  ] },
  { label: "Work", items: [
    { key: "jobledger", label: "Jobs", href: "#page=jobledger", icon: "jobledger", count: "nav-n-jobledger", title: "Jobs: every piece of assigned work and what it is doing now" },
    { key: "live", label: "Live", href: "#page=live", icon: "space", count: "nav-n-live" },
    { key: "projects", label: "Projects", href: "#status=open&amp;view=projects", icon: "projects", count: "nav-n-projects" },
    // The owner's Ideas inbox (#2156): drawn by the React shell.
    { key: "ideas", label: "Ideas", href: "#page=home&amp;pane=ideas", icon: "ideas", count: "nav-n-ideas", title: "Ideas: catch an idea, start it as work when it is ready", ownerOnly: true },
    { key: "activity", label: "Activity", href: "#page=activity", icon: "activity", title: "Activity: every run, newest first" },
    { key: "numbers", label: "Numbers", href: "#page=numbers", icon: "numbers", count: "nav-n-numbers", title: "Numbers: tracked measures, their newest reading and trend", hidden: true },
  ] },
  { label: "Automation", items: [
    { key: "jobs", label: "Schedules", href: "#status=open&amp;view=jobs", icon: "jobs", count: "nav-n-jobs" },
    { key: "workflows", label: "Workflows", href: "#page=workflows", icon: "workflows", count: "nav-n-workflows" },
    { key: "reviews", label: "Reviews", href: "#status=open&amp;view=reviews", icon: "reviews", count: "wall-rev-n" },
    { key: "events", label: "Events", href: "#status=open&amp;view=events", icon: "events", count: "wall-ev-n", title: "Events: broadcasts, who was woken and who replied" },
    { key: "failures", label: "Failures", href: "#status=open&amp;view=failures", icon: "failures", count: "wall-fail-n" },
  ] },
  { label: "Fleet", items: [
    { key: "agents", label: "Agents", href: "#page=agents", icon: "agents", count: "nav-n-agents" },
    { key: "people", label: "People", href: "#page=people", icon: "people", count: "nav-n-people" },
    { key: "org", label: "Org", href: "#page=org", icon: "org", count: "nav-n-org" },
    // Operations in the Hub (#2101 P8, R8): /mesh framed, not a jump away.
    { key: "operations", label: "Operations", href: "#page=operations", icon: "dashboard", title: "Operations: schedules, routines, nodes and agents across the fleet" },
    { key: "cost", label: "Cost", href: "#status=open&amp;view=cost", icon: "cost", count: "wall-cost-n" },
  ] },
  { label: "Owner", items: [
    { key: "settings", label: "Settings", href: "#page=settings", icon: "settings" },
  ] },
]

/** The built-in pages the Hub's menu picks from (#2149): every nav page
 *  but Settings, which is always reached from the nav foot. The href is the
 *  page's hash, unescaped (the nav writes it for HTML). */
export function hubMenuCatalog(): Array<{ label: string; items: Array<{ key: string; label: string; icon: string; href: string }> }> {
  return WALL_NAV_GROUPS.filter((g) => g.label !== "Owner")
    .map((g) => ({ label: g.label, items: g.items.map((i) => ({ key: i.key, label: i.label, icon: i.icon, href: i.href.replace(/&amp;/g, "&") })) }))
}

/** Where the owner's Settings links go (#1428, #1449): the new Settings
 *  when React draws it for this viewer (#2101, Anis 2026-11-27: one menu
 *  on Settings), else the old page, which `legacyPages` or `?legacy=1`
 *  keep. */
export function wallSettingsHref(newSettings: boolean): string {
  return newSettings ? newSettingsHref() : "#page=settings"
}

/** The nav for this viewer: without Settings (and its Owner group) unless owner. */
function wallNavGroups(owner: boolean): typeof WALL_NAV_GROUPS {
  return owner ? WALL_NAV_GROUPS : WALL_NAV_GROUPS.filter((g) => g.label !== "Owner").map((g) => ({ ...g, items: g.items.filter((i) => !i.ownerOnly) }))
}

/** A page's link in the hidden page list (the ⌘K Pages, #2101 R22), with
 *  its count, which the Workspace items and the Desk badge copy. */
function navItemHtml(i: NavItem): string {
  const n = i.count ? `<b class="ax-wall__n" id="${i.count}"></b>` : ""
  return `<a class="ax-wall__item${i.key === "wall" ? " is-on" : ""}" data-nav="${i.key}" href="${i.href}"${i.hidden ? " hidden" : ""} title="${i.title || i.label}">${NAV_ICON[i.icon]}<span>${i.label}</span>${n}</a>`
}

/** Search, Filters, and the List's Group and columns, right of the title
 *  (#2101 feed mock). The filters and the columns are popovers: the
 *  default view shows the search and the two buttons only (Rule B). */
function feedToolsHtml(): string {
  return `<label class="fd-q">${hubIcon("search")}<input id="f-q" type="search" placeholder="Search tasks" aria-label="Search tasks"><kbd>/</kbd></label>
          <button type="button" class="fd-ib fd-qbtn" data-fd-q aria-expanded="false" aria-label="Search tasks" title="Search tasks">${hubIcon("search")}</button>
          <button type="button" class="ax-btn ax-btn--ghost fd-btn" id="wall-search" data-fd-pop aria-controls="wall-filters" aria-expanded="false" title="Filters">${hubIcon("list-filter")}<span>Filters</span> <b id="wall-fn" title="Filters in use"></b></button>
          <section class="ax-wall__filters fd-pop" id="wall-filters" aria-label="Filters">
            <div class="ax-wall__fset">
            <label>Owner <select id="f-owner"><option value="">All</option></select></label>
            <label>Asked by <select id="f-asker"><option value="">All</option></select></label>
            <label>Counted for <select id="f-load"><option value="">All</option></select></label>
            <label>Status <select id="f-status">
              <option value="open">Open</option><option value="blocked">Blocked</option><option value="waiting_owner">Waiting on the owner</option><option value="stalled">Stalled</option>
              <option value="in_progress">In progress</option><option value="waiting">Waiting</option><option value="done">Done</option><option value="failed">Failed</option><option value="closed">Closed</option><option value="">All</option>
            </select></label>
            <label>No move for <select id="f-idle"><option value="">any time</option><option value="1">1+ day</option><option value="3">3+ days</option><option value="7">7+ days</option></select></label>
            <label>Project <select id="f-project"><option value="">All</option></select></label>
            <label>Goal <select id="f-goal"><option value="">All</option></select></label>
            <label>Node <select id="f-node"><option value="">All</option></select></label>
            <label>Group <select id="f-group"><option value="">All</option></select></label>
            <label>Group blocked by <select id="f-by"><option value="">nothing</option><option value="project">project</option><option value="agent">agent</option></select></label>
            <label class="ax-wall__check"><input type="checkbox" id="f-time"> Time flags only</label>
            <label class="ax-wall__check"><input type="checkbox" id="f-conc"> Concurrent only</label>
            <label class="ax-wall__check"><input type="checkbox" id="f-qa"> Awaiting QA only</label>
            </div>
            <span class="ax-wall__saved">
              <button type="button" id="v-mine" class="ax-btn ax-btn--ghost">My view</button>
              <button type="button" id="v-save" class="ax-btn ax-btn--ghost">Save as my view</button>
            </span>
          </section>
          <button type="button" class="fd-ib" id="wall-cols-btn" data-fd-pop aria-controls="fd-cols" aria-expanded="false" aria-label="Group and columns" title="Group and columns" hidden>${hubIcon("sliders-horizontal")}</button>
          <section class="fd-pop fd-cols" id="fd-cols" aria-label="Group and columns">
            <label class="fd-cols__grp">Group by <select id="f-grp"><option value="">nothing</option><option value="owner">owner</option><option value="project">project</option><option value="blocked">blocked by</option></select></label>
            <hr>
            <h2>More columns</h2>
            <label><input type="checkbox" data-fd-col="node"> Node</label>
            <label><input type="checkbox" data-fd-col="runs"> Runs</label>
            <label><input type="checkbox" data-fd-col="group"> Group</label>
          </section>`
}

/** A task's ... menu (#2101 feed mock): one for the page, placed under
 *  the button that opened it (wall-feed.client.ts fdMenuOpen). */
function feedMenuHtml(): string {
  const item = (kind: string, icon: string, label: string) => `<button type="button" role="menuitem" data-fd-do="${kind}">${hubIcon(icon)}${label}</button>`
  return `<div class="fd-menu" id="fd-menu" role="menu" aria-label="Task actions" hidden>${item("hand", "arrow-right", "Hand off to another agent")}${item("runon", "server", "Run on another machine")}${item("call", "phone", "Call me about it")}${item("space", "radio", "Start a Space")}<hr>${item("done", "circle-check", "Close as done")}</div>`
}

/** Runs as the page is parsed, before its first paint (#2101, Hakim's
 *  v0.311.3 check): the Feed and List classes the page script sets later
 *  (wall.client.ts render) are set here from the link, so the first frame
 *  already has the column, the head and, on the List, no composer. Before
 *  this the first frame was full width and jumped ~150 ms later. */
export const WALL_FIRST_FRAME_SCRIPT = `(function (r) {
  var q = new URLSearchParams(location.hash.replace(/^#/, ''));
  var p = q.get('page'), v = q.get('view') || 'feed';
  // A page React draws shows its root now, not after the feed's first read,
  // which a busy daemon answers in 10 s or more (req-01M8CTCW). render()
  // keeps the class from then on. An old #post= link waits: the old script
  // moves it to the Task page once the feed says which node keeps the post.
  var ax = typeof window !== 'undefined' && window.AX_HUB, hub = (ax && ax.pages) || [];
  if (p && hub.indexOf(p) >= 0) { r.classList.add('is-hub'); return; }
  if ((p && p !== 'wall') || q.get('post') || (v !== 'feed' && v !== 'list')) return;
  r.classList.add('is-posts');
  if (v === 'list') { r.classList.add('is-wide'); r.classList.add('is-list'); }
})(document.currentScript.parentElement);`

export function renderWallPage(opts: WallPageOpts = {}): string {
  const token = opts.localToken ? `<script>window.AX_LOCAL_TOKEN = ${JSON.stringify(opts.localToken)};</script>` : ""
  // Settings (#1428): only the owner gets its nav entry and config. Anyone
  // else who opens #page=settings is told it is for the owner.
  const owner = !!opts.owner
  const settingsCfg = owner ? `<script>window.AX_WALL_SETTINGS = ${JSON.stringify({ business: !!opts.business })};</script>`
    : opts.signIn ? `<script>window.AX_WALL_SIGN_IN = true;</script>` : ""
  // The workflow editor's bundle, loaded when its page opens (#1524).
  const editorCfg = `<script>window.AX_WALL_EDITOR = ${JSON.stringify({ src: assetUrl("workflow-editor.global.js"), owner })};</script>`
    // The Task page conversation's bundle (#2101 R16), by its hashed URL.
    + `<script>window.AX_TASK_CONVERSATION_SRC = ${JSON.stringify(assetUrl("task-conversation.global.js"))};</script>`
  // The React Hub (#2218): its tags, or "" when off or not built here.
  // Simple or full (#2226 S1): no setting is the full layout (#2466).
  const layout = opts.hub?.layout ?? resolveHubLayout()
  const hubHead = opts.hub?.react ? hubReactHead({ owner, legacyPages: opts.hub.legacyPages, layout }) : ""
  const groups = wallNavGroups(owner)
  // One side menu (#2593): in the simple layout, with the React shell, the
  // React side menu (src/hub/shell/HubMenuFrame.tsx) draws into this slot on
  // every page, and the old menu's rows step aside from the first paint.
  const reactMenu = !!hubHead && layout.layout === "simple" && hubReactPageIds(owner, opts.hub?.legacyPages ?? []).includes("home")
  const settingsHref = wallSettingsHref(!!hubHead && hubReactPageIds(owner, opts.hub?.legacyPages ?? []).includes(SETTINGS_PAGE))
  // The chat panel (#1528): the owner chats; anyone else is told it is the owner's.
  const chat = { owner, signIn: !!opts.signIn }
  const navItems = groups.map((group) => {
    const items = group.items.map((item) => navItemHtml(item.key === "settings" ? { ...item, href: settingsHref } : item)).join("\n")
    if (!group.label) return items
    if (group.label === "Owner") return `<span class="ax-wall__navlbl" aria-hidden="true">Owner</span>\n${items}`
    return `<details class="ax-wall__navgroup"><summary>${group.label}</summary>\n${items}\n</details>`
  }).join("\n")
  const dashboard = `<a class="ax-wall__item" data-nav="dashboard" href="${WALL_DASHBOARD_HREF}" title="Dashboard">${NAV_ICON.dashboard}<span>Dashboard</span></a>`
  // The old page menu (#2101 R22): no longer shown in the side menu, which
  // keeps the agents and Waiting on you · Jobs · Settings, plus Workflows
  // and Mobile app with the full layout or their switch on (#2226 S1).
  // Its links stay in the page, hidden, as the ⌘K Pages and as the counts
  // the Workspace items copy (data-n-for).
  const classic = WALL_CLASSIC_LINKS.map(([label, href]) => `<a data-nav="dash-${label.toLowerCase()}" href="${href}">Dashboard · ${label}</a>`).join("")
  // The nav on the left and the page in the middle (#1242). The right
  // column holds only a page's own side summary (Activity, Desk, Workflows,
  // Org); the Chat and Agents boxes are gone from it (#2101 R24).
  const body = `<div class="ax-wall${reactMenu ? " is-react-menu" : ""}"><script>${WALL_FIRST_FRAME_SCRIPT}</script>
  <nav class="ax-wall__nav" id="wall-nav" aria-label="${HUB_NAME}">${reactMenu ? `\n    <div id="hub-react-menu"></div>` : ""}
    <div class="ax-wall__navhead"><a class="ax-wall__logo" href="${HUB_PATH}">AgentX<small>${HUB_NAME}</small></a>${hubNavFoldHtml()}${hubRailOpenHtml()}${hubSheetCloseHtml()}</div>
${hubAgentsNavHtml()}
    <details class="lt ha__fold mt" id="wall-machines"><summary class="ha__h">${HUB_FOLD_CHEVRON}<span class="ha__ht">Machines</span><span class="ha__hn" id="wall-machines-n" data-tip="Agents working now">0</span></summary>
      <div id="wall-machines-body" aria-live="off"><p class="lt__empty">Loading the machines…</p></div>
    </details>
${hubNavFootHtml(owner, settingsHref)}
    <div class="ax-wall__pagelinks" id="wall-pagelinks" hidden>
${navItems}
${dashboard}
      <a data-nav="creator" href="#page=creator">New post</a>
      ${classic}
    </div>
  </nav>
  ${hubPanelGripHtml("nav")}
  <button type="button" class="hub-scrim" data-sheet-close tabindex="-1" aria-label="Close the menu"></button>
  <div class="ax-wall__main">${hubHead ? "\n    " + HUB_REACT_ROOT : ""}
    <header class="ax-wall__head">
      <div class="ax-wall__titlebar">${hubMenuButtonHtml()}${hubHistoryHtml()}<button type="button" id="wall-back" class="ax-wall__back" data-back aria-label="Back to the feed" hidden>←</button><h1 id="wall-title">${HUB_NAME}</h1>
        <span class="fd-switch" id="wall-switch" role="tablist" aria-label="Show as"><button type="button" role="tab" data-view="feed" class="is-on">${hubIcon("rows-3")}Feed</button><button type="button" role="tab" data-view="list">${hubIcon("table")}List</button></span>
        <span class="ax-wall__switch" id="wall-act-switch" aria-label="Show as" hidden><button type="button" class="is-on" aria-pressed="true">Feed</button><a href="/activity" title="The classic lane view, and the Map">Timeline</a></span>
        <a class="ax-btn ax-btn--ghost wwf__new" id="wall-wf-new" href="#page=editor&amp;e-new=1" hidden>New workflow</a>
        <span class="wc__acts" id="wall-cost-acts" hidden><button type="button" class="ax-btn ax-btn--ghost ax-btn--sm" data-slot="button" data-size="sm" id="wall-cost-csv" data-ccsv>${hubIcon("download", "", 14)}Export CSV</button><button type="button" class="ax-btn ax-btn--ghost ax-btn--sm" data-slot="button" data-size="sm" data-cbudgets>Budgets</button></span>
        <div class="fd-tools" id="wall-tools">${feedToolsHtml()}</div>
        <a class="wbl is-wait" id="wall-build" href="#page=live" aria-hidden="true">&nbsp;</a>${hubPanelReopenHtml()}${hubSearchButtonHtml()}${wallChatButtonHtml()}</div>
    </header>
    <form id="wall-compose" class="fd-compose" aria-label="Give an agent a task">
      <textarea id="wc-text" rows="1" maxlength="4000" placeholder="Give an agent a task. Type @ to pick who." aria-label="Give an agent a task"></textarea>
      <div class="fd-compose__row">
        <label class="fd-pick">${hubIcon("at-sign")}<select id="wc-agent" aria-label="Agent"><option value="">Any agent</option></select>${hubIcon("chevrons-up-down")}</label>
        <span id="wc-note" class="wdo__n" role="status"></span>
        <span class="fd-hint"><kbd>Enter</kbd> to send, <kbd>Shift Enter</kbd> for a new line</span>
        <button type="submit" class="fd-send" id="wc-post" aria-label="Send" title="Send" disabled>${hubIcon("arrow-up")}</button>
      </div>
    </form>
    <div class="fd-bar" id="wall-bar">
      <div class="ax-wall__views" id="wall-views" role="tablist" aria-label="Status">
        ${WALL_STATUS_TABS.map(([v, label]) => `<button type="button" role="tab" data-tab="${v}">${label} <span class="fd-n" data-tab-n></span></button>`).join("")}
      </div>
      <span class="fd-sync">${hubIcon("check")}<span id="wall-sync-w">Synced</span> <time id="wall-synced">—</time><button type="button" class="fd-ib" id="wall-refresh" aria-label="Refresh" title="Refresh">${hubIcon("refresh-cw")}</button></span>
    </div>
    <p class="ax-wall__sub"><span id="wall-count" class="ax-wall__count"></span></p>
    <section id="wall-profile" class="ax-wall__profile" aria-label="Agent profile" hidden></section>
    <section id="wall-goal" class="ax-wall__goal" aria-label="Goal" hidden></section>
    <div class="fd-loading" id="wall-loading" role="status" aria-busy="true"><span class="ax-sr">Loading the posts</span><span class="ax-af-skeleton"></span><span class="ax-af-skeleton"></span><span class="ax-af-skeleton"></span></div>
    <section id="wall-feed" class="ax-wall__feed" aria-label="Posts"></section>
    <section id="wall-list" class="ax-wall__list" aria-label="Posts as a list" hidden></section>
    <section id="wall-projects" class="ax-wall__list" aria-label="Projects" hidden></section>
    <section id="wall-failures" class="ax-wall__failures" aria-label="Failures" hidden></section>
    <section id="wall-jobs" class="ax-wall__failures" aria-label="Recurring jobs" hidden></section>
    <section id="wall-reviews" class="ax-wall__reviews" aria-label="Review queue" hidden></section>
    <section id="wall-events" class="ax-wall__reviews" aria-label="Events: broadcasts, wakes and replies" hidden></section>
    <section id="wall-decide" class="ax-wall__decide" aria-label="Waiting for your answer" hidden></section>
    <section id="wall-cost" class="ax-wall__cost" aria-label="Cost: global and per agent" hidden></section>
    <section id="wall-post" class="ax-wall__post" aria-label="Post and its thread" hidden></section>
    <section id="wall-people" class="ax-wall__people" aria-label="People who talk to the agents" hidden></section>
    <section id="wall-agents-page" class="ax-wall__agentlist" aria-label="Every agent" hidden></section>
    <section id="wall-org" class="ax-wall__org" aria-label="Org chart" hidden></section>
    <section id="wall-workflows" class="ax-wall__workflows" aria-label="Workflows and their runs" hidden></section>
    <section id="wall-editor" aria-label="Workflow editor" hidden></section>
    <section id="wall-creator" aria-label="New post: give an agent a task" hidden></section>
    <section id="wall-live" aria-label="Live sessions" hidden></section>
    <section id="wall-task" aria-label="A run: its request, conversation and steer box" hidden></section>
    <section id="wall-settings" aria-label="Settings" hidden></section>
    <section id="wall-activity" aria-label="Activity: the agents' runs, newest first" hidden></section>
    <section id="wall-numbers" class="ax-wall__numbers" aria-label="Numbers: tracked measures and their readings" hidden></section>
    ${hubMobilePageHtml()}
    ${hubOperationsPageHtml()}
    <section id="wall-jobledger" class="ax-wall__jobledger" aria-label="Jobs: assigned work and its status" hidden></section>
    ${wallChatPanelHtml(chat)}
  </div>
  ${wallContextHtml()}
  ${feedMenuHtml()}
  <div id="wall-wf-dialog" hidden></div>
</div>
${HUB_STATUS_HTML}
${hubSwitcherHtml()}`

  return renderWallDocument({
    title: `AgentX · ${HUB_NAME}`,
    body,
    css: WALL_PAGE_CSS + WALL_FEED_CSS + WALL_POST_CSS + CRON_VALUE_CSS + WALL_REVIEWS_CSS + WALL_EVENTS_CSS + WALL_DECIDE_CSS + WALL_COST_CSS + WALL_PEOPLE_CSS + WALL_ORG_CSS + WALL_WORKFLOWS_CSS + WALL_EDITOR_CSS + WALL_PAGES_CSS + WALL_LIVE_CSS + WALL_PICTURES_CSS + WALL_TASK_CSS + WALL_DIFF_CSS + WALL_CONTEXT_CSS + WALL_FILES_CSS + WALL_ACTIVITY_CSS + WALL_BUILD_CSS + WALL_NUMBERS_CSS + WALL_JOBLEDGER_CSS + WALL_AGENTS_CSS + WALL_SETTINGS_CSS + AGENT_TEMPLATES_CSS + WALL_CHAT_CSS + HUB_NAV_CSS + HUB_OPERATIONS_CSS + HUB_STATUS_CSS + HUB_USAGE_CSS + HUB_LAYOUT_CSS + HUB_PANELS_CSS + HUB_FOLDS_CSS,
    head: hubLayoutBoot(layout) + (hubHead ? "\n" + hubHead : ""),
    scripts: token + (hubHead ? TASK_EARLY_SCRIPT : "") + settingsCfg + editorCfg + // The panel and fold helpers come first: the page script draws folds with hubFoldHtml (#2352).
      `<script>${injectFns({ ...HUB_PANELS_FNS, ...HUB_FOLDS_FNS })}</script><script>${CRON_VALUE_SCRIPT}\n${WALL_PAGE_SCRIPT}</script><script>${WALL_CHAT_SCRIPT}</script><script>${HUB_PANELS_SCRIPT}\n${HUB_FOLDS_SCRIPT}</script>`,
  })
}

const WALL_PAGE_CSS = `
/* A display rule beats the user agent's [hidden] rule: keep hidden hidden. */
.ax-wall [hidden] { display: none !important; }
/* The three-column layout lives in wall-space.ts (#1242). */

/* The live tree at the top of the nav (#2101 PR 1c, wall-tree.ts):
   machine → project → work item → agent; a spinner while an agent works,
   a green dot once it is done, a count per machine. */
.lt { flex: none; margin: 0 0 10px; padding: 0 0 10px; border-bottom: 1px solid var(--ax-border); min-width: 0; }
.lt__h { display: flex; align-items: baseline; justify-content: space-between; font-size: 11px; font-weight: 500; color: var(--ax-muted); margin: 0; padding: 4px 10px 6px; }
.lt__h a { color: var(--ax-muted); text-decoration: none; font-size: 11px; }
.lt__h a:hover { color: var(--ax-accent); }
/* No scroll area of its own: the nav scrolls as a whole, so no row or
   machine is ever hidden inside the tree (Hakim review of 64407073). */
.lt__empty, .lt__idle { margin: 0; padding: 2px 10px 6px; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.lt details > summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 6px; border-radius: var(--ax-radius-sm); }
.lt details > summary::-webkit-details-marker { display: none; }
.lt details > summary::before { content: ""; flex: none; width: 0; height: 0; border-left: 4px solid currentColor; border-top: 3.5px solid transparent; border-bottom: 3.5px solid transparent; color: var(--ax-muted); transition: transform .12s ease; }
.lt details[open] > summary::before { transform: rotate(90deg); }
.lt details > summary:hover { background: var(--ax-surface-3); }
.lt details > summary:focus-visible, .lt__row:focus-visible { outline: 2px solid var(--ax-accent); outline-offset: -2px; }
.lt__m > summary { padding: 5px 8px; font-size: 13px; font-weight: 600; color: var(--ax-text); }
.lt__mach { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lt__badge { flex: none; font-size: 11px; font-weight: 600; min-width: 20px; padding: 0 6px; line-height: 18px; text-align: center; border-radius: var(--ax-radius-pill); background: var(--ax-surface-2); color: var(--ax-muted); font-variant-numeric: tabular-nums; }
.lt__badge.is-live { background: color-mix(in srgb, var(--ax-accent) 16%, transparent); color: var(--ax-accent); }
.lt__asof { flex: none; font-size: 11px; font-weight: 400; color: var(--ax-muted); font-variant-numeric: tabular-nums; }
.lt__badge.is-silent { background: var(--ax-amber-t); color: var(--ax-amber-ink); font-weight: 500; }
.lt__p { margin-left: 10px; }
.lt__p > summary { padding: 3px 8px; font-size: 12px; color: var(--ax-text-2); }
.lt__proj { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lt__n { font-size: 11px; color: var(--ax-muted); font-variant-numeric: tabular-nums; }
.lt__i { margin-left: 12px; padding-left: 6px; border-left: 1px solid var(--ax-border); }
.lt__item { font-size: 11px; color: var(--ax-muted); padding: 4px 6px 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lt__done .lt__row { margin-left: 12px; }
.lt__row { display: flex; align-items: flex-start; gap: 7px; padding: 4px 6px; border-radius: var(--ax-radius-sm); color: var(--ax-text); text-decoration: none; min-width: 0; }
a.lt__row:hover { background: var(--ax-surface-3); }
.lt__ico { flex: none; display: inline-flex; margin-top: 1px; color: var(--ax-text); }
.lt__prov { width: 14px; height: 14px; }
/* An engine's logo in its own colours (engine-icons.ts, #2272); one-colour marks take the text colour. */
.ax-eng { width: 1em; height: 1em; flex: none; vertical-align: -0.125em; color: var(--ax-text); }
.lt__txt { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.lt__title { font-size: 12.5px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lt__sub { font-size: 11px; color: var(--ax-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.lt__who { font-weight: 500; }
.lt__row.is-done .lt__title { color: var(--ax-text-2); }
.lt__more { display: block; margin-left: 12px; padding: 2px 6px 4px 23px; font-size: 11px; color: var(--ax-muted); text-decoration: none; }
.lt__more:hover { color: var(--ax-accent); }
/* The Machines fold (#2101, wall-machines.ts): mesh › machine › run,
   under the agent list; folded on load, one line tall. */
.mt { margin: 0 0 6px; padding: 0 0 4px; }
.mt > .ha__h { margin-top: 6px; }
.lt__mesh > summary { padding: 5px 8px; font-size: 13px; font-weight: 600; color: var(--ax-text); }
.lt__mesh > .lt__m { margin-left: 10px; }
.lt__mesh .lt__n { flex: none; }
/* One fold arrow in the side menu: lucide chevron-right, as the agent
   list's (hub-nav.ts .ha__chev), drawn as a mask so it takes the text colour. */
.mt details > summary::before { content: ""; width: 14px; height: 14px; border: 0; background: currentColor; -webkit-mask: ${HUB_CHEVRON_MASK} center / contain no-repeat; mask: ${HUB_CHEVRON_MASK} center / contain no-repeat; transition: transform 150ms ease-out; }
@media (prefers-reduced-motion: reduce) { .mt details > summary::before { transition: none; } }
.lt__m > .lt__row, .lt__m > .lt__idle { margin-left: 12px; }
.lt__m > .lt__ws { margin-left: 31px; }
/* C5: a hand-off whose run shows on its own machine is one pointer line. */
.lt__ptr { display: block; font-size: 12px; color: var(--ax-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
a.lt__ptr:hover { color: var(--ax-accent); }
/* R10: a post that folds its copies says so, under its text. */
.wp__copies { font-size: var(--ax-fs-xs); color: var(--ax-muted); margin: 4px 0 0; }
.wp__copies a { color: var(--ax-muted); }
/* The workers a run started (#2145), indented under its row: a small
   ring while working, a green dot done, red failed, amber waiting. */
.lt__ws { margin: 0 0 2px 19px; padding-left: 6px; border-left: 1px dashed var(--ax-border); }
.lt__wk { display: flex; align-items: flex-start; gap: 6px; padding: 2px 6px; border-radius: var(--ax-radius-sm); color: var(--ax-text-2); text-decoration: none; min-width: 0; }
a.lt__wk:hover { background: var(--ax-surface-3); }
.lt__wk:focus-visible { outline: 2px solid var(--ax-accent); outline-offset: -2px; }
.lt__wk .lt__title { font-size: 12px; }
/* Working: a turning ring. Done: a green dot. */
.lt__spin, .lt__dot { flex: none; width: 10px; height: 10px; margin-top: 4px; border-radius: 50%; }
.lt__spin { border: 2px solid color-mix(in srgb, var(--ax-accent) 25%, transparent); border-top-color: var(--ax-accent); animation: lt-spin .8s linear infinite; box-sizing: border-box; }
.lt__dot { background: var(--ax-green); box-shadow: 0 0 0 2px color-mix(in srgb, var(--ax-green) 22%, transparent); width: 8px; height: 8px; margin: 5px 1px 0; }
@keyframes lt-spin { to { transform: rotate(360deg); } }
/* Reduced motion: the ring stops turning and stays still (no movement). */
@media (prefers-reduced-motion: reduce) {
  .lt__spin { animation: none; border-color: var(--ax-accent); border-right-color: transparent; }
  .lt details > summary::before { transition: none; }
}
.ax-wall__empty, .ax-wall__count { color: var(--ax-muted); font-size: var(--ax-fs-sm); margin: 0; }
.ax-wall__feed .ax-wall__empty, .ax-wall__list > .ax-wall__empty { padding: 32px 16px; text-align: center; }

/* Sticky header: title, post count and sync, then the views as underlined tabs. */
.ax-wall__head { position: sticky; top: 0; z-index: 3; background: color-mix(in srgb, var(--ax-bg) 85%, transparent); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); border-bottom: 1px solid var(--ax-border); }
.ax-wall__titlebar { padding: 14px 16px 2px; }
.ax-wall__titlebar h1 { font-size: 20px; font-weight: 800; margin: 0; }
.ax-wall__sub { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; margin: 0; padding: 0 16px 6px; color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.ax-wall__sub .ax-wall__count { font-size: var(--ax-fs-xs); }
.ax-wall__sync { display: inline-flex; flex-wrap: wrap; gap: 4px 6px; align-items: baseline; }
.ax-wall__sync.is-stale time { color: var(--ax-warn); }
.ax-wall__sync button { font: inherit; background: none; border: 0; padding: 0; color: var(--ax-accent); cursor: pointer; }
.ax-wall__views { display: flex; overflow-x: auto; scrollbar-width: none; }
.ax-wall__views button { flex: 1 0 auto; font: inherit; font-weight: 600; background: none; border: 0; border-bottom: 3px solid transparent; color: var(--ax-muted); padding: 14px 12px 11px; cursor: pointer; white-space: nowrap; }
.ax-wall__views button:hover { background: var(--ax-surface); }
.ax-wall__views button.is-on { color: var(--ax-text); border-bottom-color: var(--ax-accent); }
.ax-wall__views .ax-wall__search { flex: 0 0 auto; display: inline-flex; align-items: center; padding: 10px 14px; }
.ax-wall__search svg { width: 18px; height: 18px; }
.ax-wall__search[aria-expanded="true"] { color: var(--ax-accent); }
/* Feed or List, a small switch beside the title (#1355). */
.ax-wall__switch { margin-left: 12px; flex: none; display: inline-flex; border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius-pill); overflow: hidden; }
.ax-wall__switch button { font: inherit; font-size: var(--ax-fs-xs); font-weight: 600; background: none; border: 0; color: var(--ax-muted); padding: 4px 12px; cursor: pointer; }
.ax-wall__switch button.is-on { background: var(--ax-text); color: var(--ax-bg); }

/* The composer at the top of the feed (#1355). */
.ax-wall__compose { display: flex; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--ax-border); margin: 0; }
.ax-wall__compose .av { cursor: default; font-size: 12px; }
.ax-wall__composeb { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.ax-wall__compose textarea { width: 100%; font: inherit; font-size: 17px; color: var(--ax-text); background: none; border: 0; resize: vertical; padding: 8px 0; }
.ax-wall__compose textarea:focus { outline: none; }
.ax-wall__composerow { display: flex; gap: 8px; align-items: center; justify-content: flex-end; border-top: 1px solid var(--ax-border); padding-top: 8px; }
.ax-wall__composerow .wdo__n { margin-right: auto; }

/* Filters: a search line; the rest open under "Filters", as on X. */
.ax-wall__filters { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; font-size: var(--ax-fs-xs); color: var(--ax-muted); padding: 10px 16px; border-bottom: 1px solid var(--ax-border); }
.ax-wall__filters label { display: inline-flex; gap: 4px; align-items: center; }
.ax-wall__filters select, .ax-wall__filters input[type=search] { font: inherit; background: var(--ax-surface); color: var(--ax-text); border: 1px solid var(--ax-border); border-radius: var(--ax-radius-pill); padding: 4px 10px; max-width: 160px; }
.ax-wall__filters input[type=search] { flex: 1 1 140px; max-width: none; padding: 8px 14px; font-size: var(--ax-fs-sm); }
.ax-wall__filters input[type=search]:focus { outline: none; border-color: var(--ax-accent); background: var(--ax-bg); }
.ax-wall__saved { display: flex; gap: 6px; }
.ax-wall__saved .ax-btn { font-size: var(--ax-fs-xs); padding: 3px 12px; }
.ax-wall__filters input[type=search] { order: -1; flex-basis: 100%; }
/* Closed until the search button opens it (#1355). */
.ax-wall__filters:not(.is-open) { display: none; }
/* The search box first; the filters fold behind one "Filters" header (#2352). */
.ax-wall__fold { flex-basis: 100%; }
.ax-wall__fold > summary { margin: 0; }
.ax-wall__fset { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; padding: 4px 6px 2px; }
.wag__grp > summary { margin: 8px 10px 0; }
.wag__grp > .axp-more, #wall-decide .axp-more { margin: 8px 10px 12px; }

/* Avatars: initials on a colour taken from the agent id. */
.av { --av-h: 210; width: 40px; height: 40px; border-radius: 50%; flex: none; display: inline-flex; align-items: center; justify-content: center;
  background: hsl(var(--av-h) 55% 46%); color: #fff; font-weight: 700; font-size: 14px; border: 0; padding: 0; cursor: pointer; text-decoration: none; position: relative; }
.av--sm { width: 28px; height: 28px; font-size: 11px; }
.av--lg { width: 88px; height: 88px; font-size: 30px; border: 4px solid var(--ax-bg); cursor: default; }
.av--person { background: var(--ax-muted); }
.av--pic { background: var(--ax-surface-2); overflow: visible; }
.av--pic img { width: 100%; height: 100%; border-radius: 50%; object-fit: cover; display: block; }
.av.is-live::after { content: ""; position: absolute; right: -1px; bottom: -1px; width: 10px; height: 10px; border-radius: 50%; background: var(--ax-green); border: 2px solid var(--ax-surface); }

/* Posts */
.wp { display: flex; gap: 12px; padding: 12px 16px; border-bottom: 1px solid var(--ax-border); }
.wp:hover { background: color-mix(in srgb, var(--ax-surface) 55%, transparent); }
.wp.is-blocked, .wp.is-concurrent { box-shadow: inset 3px 0 0 var(--ax-amber); }
.wp.is-failed { box-shadow: inset 3px 0 0 var(--ax-red); }
.wp__b { flex: 1; min-width: 0; }
.wp__by { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; color: var(--ax-muted); font-size: var(--ax-fs-sm); }
.wp__by .name { color: var(--ax-text); font-weight: 700; font-size: var(--ax-fs); background: none; border: 0; padding: 0; font-family: inherit; cursor: pointer; }
.wp__by .name:hover { text-decoration: underline; }
.wp__by .state { margin-left: auto; }
.wp__via { color: var(--ax-muted); font-size: var(--ax-fs-xs); margin-top: 1px; overflow-wrap: anywhere; }
.wp__via b { color: var(--ax-text-2); font-weight: 500; }
.wp__title { font-size: var(--ax-fs); font-weight: 700; line-height: 1.35; margin: 2px 0 0; overflow-wrap: anywhere; }
/* Result first (#1242): the answer is the post, the request opens under it. */
/* Compact in the feed (#1355): at most three lines; the opened post has it all. */
.wp__result { font-size: var(--ax-fs); line-height: 1.4; margin: 2px 0 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
/* A post in the feed opens on its own when selected (#1316). */
.wp[data-post] { cursor: pointer; }
.wp[data-post]:focus-visible { outline: 2px solid var(--ax-accent); outline-offset: -2px; }
.wp__link { color: inherit; text-decoration: none; }
.wp__link:hover { text-decoration: underline; }
.wp--open { padding-top: 16px; }
.wp--open:hover { background: none; }
.wp--open .wp__result { display: block; font-size: 17px; line-height: 1.5; overflow: visible; }
.wp__th { font-size: var(--ax-fs); font-weight: 800; margin: 14px 0 0; padding-top: 12px; border-top: 1px solid var(--ax-border); }

/* The opened task (#1355): title, where it stands, plan, result, facts. */
.wtk__title { font-size: 21px; line-height: 1.3; font-weight: 800; margin: 6px 0 12px; }
/* The goal filter's line (#1392): its progress and cost over the posts. */
.ax-wall__goal { padding: 12px 16px; border-bottom: 1px solid var(--ax-border); }
.wgl { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-size: var(--ax-fs-sm, 13px); }
.wgl h2 { margin: 0; font-size: 15px; font-weight: 700; overflow-wrap: anywhere; flex: 1 1 100%; }
.wgl__bar { flex: 0 0 120px; height: 6px; border-radius: 3px; background: var(--ax-border); overflow: hidden; }
.wgl__bar i { display: block; height: 100%; background: var(--ax-green); }
.wgl__n { color: var(--ax-text-2); font-family: var(--ax-mono); font-size: 12px; }
.wgl .ax-btn { margin-left: auto; }
.wgl__note { margin: 6px 0 0; color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.wtk__prog { display: flex; list-style: none; margin: 0 0 12px; padding: 0; border: 1px solid var(--ax-border); border-radius: var(--ax-radius); overflow: hidden; }
.wtk__prog li { flex: 1; min-width: 0; padding: 8px 10px; border-left: 1px solid var(--ax-border); border-top: 3px solid var(--ax-border); font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wtk__prog li:first-child { border-left: 0; }
.wtk__prog b { display: block; font-size: var(--ax-fs-sm, 13px); color: var(--ax-text-2); }
.wtk__prog span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wtk__prog .is-done { border-top-color: var(--ax-green); }
.wtk__prog .is-now { border-top-color: var(--ax-accent); }
.wtk__prog .is-now b { color: var(--ax-accent); }
.wtk__prog .is-wait { border-top-color: var(--ax-amber, var(--ax-warn)); }
.wtk__prog .is-wait b { color: var(--ax-amber-ink, var(--ax-warn)); }
.wtk__prog .is-end { border-top-color: var(--ax-muted); }
.wtk__sec { margin: 14px 0 0; }
.wtk__sec h2 { font-size: var(--ax-fs); font-weight: 800; margin: 0 0 6px; }
.wtk__sec h2 .k { font-weight: 400; margin-left: 6px; }
.wtk__plan { list-style: none; margin: 0; padding: 0; }
.wtk__plan li { display: flex; gap: 10px; padding: 8px 0; border-top: 1px solid var(--ax-border); }
.wtk__plan li > div { min-width: 0; overflow-wrap: anywhere; }
.wtk__plan .av { vertical-align: middle; margin: 0 2px 0 6px; }
.wtk__mark { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 1.5px solid var(--ax-border-2); display: grid; place-items: center; font-size: 12px; font-weight: 800; color: var(--ax-muted); }
.wtk__plan .is-done .wtk__mark { border-color: var(--ax-green); color: var(--ax-green); }
.wtk__plan .is-active .wtk__mark { border-color: var(--ax-accent); color: var(--ax-accent); }
.wtk__plan .is-blocked .wtk__mark { border-color: var(--ax-amber, var(--ax-warn)); color: var(--ax-amber-ink, var(--ax-warn)); }
.wtk__note { font-size: var(--ax-fs-xs); color: var(--ax-amber-ink, var(--ax-warn)); margin-top: 2px; }
.wtk__facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 14px 0 0; padding: 10px 12px; background: var(--ax-surface); border-radius: var(--ax-radius); font-size: var(--ax-fs-xs); }
.wtk__facts dt { color: var(--ax-muted); }
.wtk__facts dd { margin: 0; color: var(--ax-text-2); min-width: 0; overflow-wrap: anywhere; }
.wtk__facts .is-warn { color: var(--ax-amber-ink, var(--ax-warn)); }
@media (max-width: 640px) { .wtk__prog { flex-wrap: wrap; } .wtk__prog li { flex: 1 1 45%; } }
.ax-wall__back { font: inherit; font-size: 20px; line-height: 1; background: none; border: 0; border-radius: var(--ax-radius-pill); color: var(--ax-text); padding: 6px 10px; margin: 0 8px 0 -10px; cursor: pointer; }
.ax-wall__back:hover { background: var(--ax-surface); }
.ax-wall__titlebar { display: flex; align-items: center; }

/* Markdown in results, thread lines and summaries (#1316). */
.ax-md p { margin: 0 0 6px; white-space: pre-line; }
.ax-md > :last-child { margin-bottom: 0; }
.ax-md h1, .ax-md h2, .ax-md h3, .ax-md h4 { font-size: 1em; font-weight: 800; margin: 8px 0 4px; }
.ax-md ul, .ax-md ol { margin: 0 0 6px; padding-left: 22px; }
.ax-md li.task { list-style: none; margin-left: -18px; }
.ax-md code { font-family: var(--ax-mono); font-size: 0.9em; background: var(--ax-surface-2); border-radius: var(--ax-radius-sm); padding: 0 4px; }
.ax-md pre { background: var(--ax-surface-2); border-radius: var(--ax-radius); padding: 8px 10px; overflow-x: auto; margin: 0 0 6px; }
.ax-md pre code { background: none; padding: 0; white-space: pre; }
.ax-md blockquote { margin: 0 0 6px; padding-left: 10px; border-left: 3px solid var(--ax-border-2); color: var(--ax-muted); }
.ax-md table { border-collapse: collapse; font-size: var(--ax-fs-sm); margin: 0 0 6px; display: block; overflow-x: auto; }
.ax-md th, .ax-md td { border: 1px solid var(--ax-border-2); padding: 3px 8px; text-align: left; }
.ax-md hr { border: 0; border-top: 1px solid var(--ax-border); margin: 8px 0; }
.ax-md a { color: var(--ax-accent); }
.wp__from { color: var(--ax-muted); font-size: var(--ax-fs-xs); margin-top: 2px; }
.wp__from a { color: inherit; }
.wp__ask { margin-top: 6px; border-left: 2px solid var(--ax-border); padding-left: 8px; font-size: var(--ax-fs-sm); }
.wp__ask summary { cursor: pointer; color: var(--ax-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wp__ask summary .k { color: var(--ax-text-2); font-weight: 600; }
.wp__ask[open] summary { white-space: normal; color: var(--ax-text); }
.chip { display: inline-block; font-size: var(--ax-fs-xs); line-height: 1.5; border-radius: var(--ax-radius-pill); padding: 0 9px; background: var(--ax-blue-t, var(--ax-surface-2)); color: var(--ax-accent); white-space: nowrap; }
.chip--done { background: color-mix(in srgb, var(--ax-green) 15%, transparent); color: var(--ax-green); }
.chip--warn { background: var(--ax-amber-t, color-mix(in srgb, var(--ax-amber) 18%, transparent)); color: var(--ax-amber-ink, var(--ax-warn)); }
.chip--err { background: var(--ax-red-t, color-mix(in srgb, var(--ax-red) 15%, transparent)); color: var(--ax-red-ink, var(--ax-err)); }
.chip--ghost { background: var(--ax-surface-2); color: var(--ax-muted); }
.wp__block { margin-top: 6px; font-size: var(--ax-fs-sm); color: var(--ax-amber-ink, var(--ax-warn)); }
.wp__qa { margin-top: 4px; font-size: var(--ax-fs-xs); }
.wp__flag { margin-top: 4px; font-size: var(--ax-fs-xs); color: var(--ax-warn); }
.wp__meta { display: flex; flex-wrap: wrap; gap: 2px 12px; font-size: var(--ax-fs-xs); color: var(--ax-muted); margin-top: 8px; }
.wp__meta b { color: var(--ax-text-2); font-weight: 500; }
/* The action row, as under a post on a social feed. */
.wp__acts { display: flex; flex-wrap: wrap; gap: 4px 22px; align-items: center; margin-top: 8px; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wp__acts a, .wp__acts button, .wp__acts span { display: inline-flex; align-items: center; gap: 5px; color: var(--ax-muted); text-decoration: none; font: inherit; background: none; border: 0; padding: 2px 0; cursor: pointer; }
.wp__acts span { cursor: default; }
.wp__acts a:hover, .wp__acts button:hover { color: var(--ax-accent); }
.wp__acts .is-err { color: var(--ax-red-ink, var(--ax-err)); }
.wp__acts svg { width: 16px; height: 16px; flex: none; }
.wp__acts .home { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; }
.ax-conc { display: block; margin-top: 4px; font-size: var(--ax-fs-xs); color: var(--ax-amber-ink, var(--ax-warn)); overflow-wrap: anywhere; }
.ax-conc a { color: inherit; font-family: var(--ax-mono); }

/* Decision cards: a quoted card inside the post. */
.wc { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-lg); background: var(--ax-bg-elev); font-size: var(--ax-fs-sm); }
.wc.is-soon { border-color: var(--ax-red); }
.wc__head { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
.wc__head b { overflow-wrap: anywhere; }
.wc__ask { margin: 4px 0 0; color: var(--ax-text-2); overflow-wrap: anywhere; }
.wc__facts { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 6px 0 0; }
.wc__facts dt { color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.wc__facts dd { margin: 0; overflow-wrap: anywhere; }
.wc__facts .k { color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.wc__foot { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-top: 6px; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wc__foot a { color: var(--ax-accent); }

/* The thread: replies with small avatars on one line down the left. */
.wt { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; }
.wt > li { display: flex; gap: 10px; position: relative; padding: 6px 0; font-size: var(--ax-fs-sm); }
.wt > li::before { content: ""; position: absolute; left: 13px; top: 0; bottom: 0; border-left: 2px solid var(--ax-border); }
.wt > li:first-child::before { top: 14px; }
.wt > li:last-child::before { bottom: calc(100% - 14px); }
.wt > li > .av { z-index: 1; cursor: default; }
.wt .wr { flex: 1; min-width: 0; }
.wt .who { font-weight: 700; }
.wt time, .wt .k { color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.wt .txt { overflow-wrap: anywhere; color: var(--ax-text-2); margin-top: 2px; }
.wt .is-err .txt { color: var(--ax-red-ink, var(--ax-err)); }
.wt .ids { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.wt .ids a, .wt .ids span, .wt .men { font-family: var(--ax-mono); font-size: var(--ax-fs-xs); background: var(--ax-surface-2); border-radius: var(--ax-radius-sm); padding: 0 4px; color: var(--ax-text-2); text-decoration: none; }
.wt .men { background: var(--ax-blue-t, var(--ax-surface-2)); }
.wt .more { font: inherit; font-size: var(--ax-fs-xs); background: none; border: 0; color: var(--ax-accent); cursor: pointer; padding: 0; }
.wt .wt { margin-top: 4px; }

/* What the owner does from an open post (#1316): comment, call, Space. */
.wdo { margin: 12px 0 0; padding: 12px 0 0; border-top: 1px solid var(--ax-border); display: flex; flex-direction: column; gap: 8px; }
.wdo__l { font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.wdo__t { width: 100%; font: inherit; color: var(--ax-text); background: var(--ax-bg); border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius); padding: 8px 10px; resize: vertical; }
.wdo__row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.wdo__row .wdo__t { flex: 1; min-width: 160px; width: auto; }
.wdo__sp { display: inline-flex; gap: 6px; align-items: center; }
.wdo__sp select, #wdo-hand { font: inherit; font-size: var(--ax-fs-sm); color: var(--ax-text); background: var(--ax-bg); border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius-pill); padding: 5px 10px; }
.wdo__n { margin: 0; font-size: var(--ax-fs-sm); color: var(--ax-muted); }
.wdo__n:empty { display: none; }
.wsp { border: 1px solid var(--ax-border-2); border-radius: var(--ax-radius-lg); padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.wsp__t { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: var(--ax-fs-sm); max-height: 260px; overflow-y: auto; }

/* Agent profile: shown above the feed when the owner filter names one agent. */
.ax-wall__profile { border-bottom: 1px solid var(--ax-border); }
.wpf__banner { height: 96px; background: linear-gradient(120deg, hsl(var(--av-h) 55% 46%), hsl(calc(var(--av-h) + 40) 60% 60%)); }
.wpf { padding: 0 16px 12px; }
.wpf__top { display: flex; justify-content: space-between; align-items: flex-end; margin-top: -44px; }
.wpf__top .ax-btn { margin-bottom: 4px; }
.wpf h2 { margin: 6px 0 0; font-size: 20px; font-weight: 800; }
.wpf .h { color: var(--ax-muted); font-size: var(--ax-fs-sm); }
.wpf__stats { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 0; font-size: var(--ax-fs-sm); color: var(--ax-muted); }
.wpf__stats b { color: var(--ax-text); }
.wpf__org button { padding: 0; border: 0; background: none; color: var(--ax-accent, inherit); font: inherit; cursor: pointer; }
.wpf__spend { margin: 6px 0 0; font-size: var(--ax-fs-sm); color: var(--ax-muted); }
.wpf__spend b { color: var(--ax-text); }
.wpf__spend a { color: var(--ax-accent); text-decoration: none; margin-left: 4px; }
.wpf__links { display: flex; gap: 14px; margin-top: 8px; font-size: var(--ax-fs-sm); }
.wpf__links a { color: var(--ax-accent); text-decoration: none; }

/* Side column boxes (the dashboard links are styled in wall-space.ts) */
.ax-wall__classicd { margin-top: 8px; font-size: var(--ax-fs-xs); }
.ax-wall__classicd summary { cursor: pointer; color: var(--ax-accent); margin-bottom: 6px; }
.wa { display: flex; gap: 10px; align-items: center; padding: 7px 0; width: 100%; font: inherit; color: inherit; text-align: left; background: none; border: 0; cursor: pointer; border-radius: var(--ax-radius); }
.wa:hover .wa__n b { text-decoration: underline; }
.wa.is-on .wa__n b { color: var(--ax-accent); }
.wa__n { min-width: 0; font-size: var(--ax-fs-sm); }
.wa__n b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa__n small { display: block; color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.wa-more { font: inherit; font-size: var(--ax-fs-sm); background: none; border: 0; padding: 6px 0 0; color: var(--ax-accent); cursor: pointer; }

/* Agents as a page (#1316): rows come from wall-agents.ts (#2144). */

/* List and failures */
.ax-wall__list { overflow-x: auto; }
.wl { width: 100%; border-collapse: collapse; font-size: var(--ax-fs-sm); }
.wl th, .wl td { text-align: left; padding: 8px; border-bottom: 1px solid var(--ax-border); vertical-align: top; }
.wl th { font-size: var(--ax-fs-xs); color: var(--ax-muted); font-weight: 500; cursor: pointer; white-space: nowrap; }
.wl td.num { text-align: right; font-variant-numeric: tabular-nums; }
.wl a { color: var(--ax-text); }
.ax-wall__failures { padding: 12px 16px; }
/* Failures (#2101 batch 10, orca-design): fold headers, hairline rows, one action per row. */
.wfail + .wfail { margin-top: 8px; }
.wfail__rows { list-style: none; padding: 0; margin: 0; }
.wfail__row { display: flex; align-items: center; gap: 12px; padding: 8px 6px; border-bottom: 1px solid var(--ax-border); }
.wfail__row:last-child { border-bottom: 0; }
.wfail__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.wfail__name { font-size: var(--ax-fs); font-weight: 600; color: var(--ax-text); overflow-wrap: anywhere; }
.wfail__meta { font-size: var(--ax-fs-sm); color: var(--ax-muted); }
.wfail__id { font-family: var(--ax-mono); font-size: var(--ax-fs-xs); }
.wfail__err { font-size: var(--ax-fs-sm); color: var(--ax-text-2); overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.wfail__err.is-mono { font-family: var(--ax-mono); font-size: var(--ax-fs-xs); }
.wfail__act { flex: none; }
.wfail__note { padding: 6px; }
.wfail__skel { padding: 2px 0; }
@media (max-width: 640px) { .wfail__row { flex-wrap: wrap; } .wfail__act { margin-left: auto; } }

/* Narrow widths: the column order is set in wall-space.ts. */
@media (max-width: 640px) {
  .ax-wall__filters label { flex: 1 1 45%; display: flex; flex-direction: column; align-items: stretch; gap: 2px; }
  .ax-wall__filters select, .ax-wall__filters input[type=search] { max-width: none; width: 100%; }
  .ax-wall__head { position: static; }
  .wp { padding: 12px; gap: 10px; }
  .wp__acts { gap: 4px 16px; }
  .wl thead { display: none; }
  .wl tr { display: block; border-bottom: 1px solid var(--ax-border); padding: 6px 0; }
  .wl td { display: inline-block; border: 0; padding: 2px 6px 2px 0; }
  .wl td:first-child { display: block; }
  .wc__facts { grid-template-columns: 1fr; }
  .wc__facts dd { margin-bottom: 4px; }
}
`
