// --- The Agents manager in the Hub (#2144) ---
//
// The Hub's Agents page lists every agent the machines report. For the
// owner it is also the place to set agents up, as Orca's Bots panel is:
// a status per agent (working, needs you, idle, paused, not started), one
// form in a right Sheet to create or edit an agent, and per agent Edit and
// Pause or Resume, with Test drive and Remove in its "…" menu. Remove asks
// in an alert dialog that says what goes and what stays.
//
// Every write goes to a route that already existed, under the Hub's
// owner-only prefix (/api/admin/wall/settings/*, wall-actions.ts), so
// board-dashboard.ts refuses it without the owner's token. The fields,
// checks and call plans are the one agent form (src/agents/agent-form.ts);
// this file draws the markup and wall-agents.client.ts sends the calls.
//
// Shipped to the browser through injectFns, so each function is
// self-contained: the only calls between them are to other injected
// functions (these and agent-form.ts's agm*). Every piece of fleet text
// goes through agmEsc.

import type { AgmBound, AgmErrors, AgmForm, AgmKey } from "@/agents/agent-form"
import * as agentForm from "@/agents/agent-form"
import * as hubAgents from "./hub-agents"
import { hubIconMap } from "./hub-lucide"

// The bodies below call the form spec's agm* functions by their bare names.
// In the page they are globals (wall.client.ts injects them with these).
// A module import would compile, under vitest and tsx, to a namespace
// reference (__vite_ssr_import_0__.agmField) the page does not have, so on
// the server the same functions are set on globalThis instead.
declare global {
  var agmField: typeof agentForm.agmField
  var agmModelGroups: typeof agentForm.agmModelGroups
  var agmModelHelp: typeof agentForm.agmModelHelp
  var agmSlug: typeof agentForm.agmSlug
  var agmWorkspacePath: typeof agentForm.agmWorkspacePath
  var haStateIcon: typeof hubAgents.haStateIcon
}
globalThis.agmField = agentForm.agmField
globalThis.agmModelGroups = agentForm.agmModelGroups
globalThis.agmModelHelp = agentForm.agmModelHelp
globalThis.agmSlug = agentForm.agmSlug
globalThis.agmWorkspacePath = agentForm.agmWorkspacePath
// The one state set (orca-design recipes §9), shared with the side menu.
globalThis.haStateIcon = hubAgents.haStateIcon

export type { AgmAgent, AgmBound, AgmErrors, AgmForm, AgmPlan, AgmStep } from "@/agents/agent-form"
// Re-exports only (no local binding): a local agmSlug would be what the
// bundler points the bodies' bare agmSlug at, and the page has no such name.
export { agmCreateSteps, agmEditSteps, agmFormOf, agmSlug } from "@/agents/agent-form"

/** What the page knows about an agent's state right now. */
export interface AgmFacts {
  /** Tasks running now, on every machine. */
  running: number
  /** Items that wait on the owner: Needs you cards and posts. */
  needs: number
  /** Its hold from the org view: "paused", "waiting" (approval), or "". */
  hold: string
  /** A machine reports it: false for an agent saved but not started yet. */
  started: boolean
}
export interface AgmStatus { key: "needs" | "paused" | "working" | "off" | "idle"; label: string; title: string }
/** One agent row, as the page knows it (recipes §2). Text fields are
 *  plain and escaped here; `last` is the page's own <time> markup. */
export interface AgmRow {
  id: string; name: string; face: string; pic?: string; status: AgmStatus
  role?: string; engine?: string; model?: string; last?: string
  /** The org links after the role (reports to, dotted line to, acts for),
   *  each the page's own markup, as orgMemberHtml draws a member. */
  org?: string[]
  /** Counts the reader acts on, only when not zero: a link, or the agent's posts. */
  counts?: Array<{ n: number; label: string; href?: string; posts?: boolean; tone?: string }>
  /** The one action shown at rest: Approve, Answer, Open run. */
  primary?: { label: string; href: string }
  /** Its live run, when one runs: the "…" menu offers it when the action at rest is another. */
  run?: string
  /** The owner may edit it: Edit, Pause or Resume, Test drive, Remove. */
  owner?: boolean; hold?: string; started?: boolean
  call?: boolean; settings?: string; activity?: string
  /** The open "…" menu's agent id, and what opens under the row (its test drive). */
  menu?: string; below?: string
}
export interface AgmTestDrive { agent: string; msgs: Array<{ kind: string; text: string }>; busy?: boolean }
/** The Sheet's state beyond the values: the note under the buttons, the
 *  fields' errors, which folds are open, the daemon's folder and the home
 *  folder (to show where the workspace resolves), and `enter` on the first
 *  paint only, so a repaint does not slide it in again. */
export interface AgmSheetOpts {
  note?: string; bound?: AgmBound; errors?: AgmErrors; open?: { channels?: boolean; advanced?: boolean }
  base?: string; home?: string; enter?: boolean
  /** The phone (#2144 PR 2): no Settings link (Settings is the computer's
   *  Hub), and no Channels fold: bots are set up on the computer. */
  phone?: boolean
}
/** The Remove confirm: which agent, its workspace folder, and the tasks it
 *  runs now (from the server's 409; 0 until then). */
export interface AgmRemoveAsk { id: string; name: string; workspace: string; running: number }

export function agmEsc(s: unknown): string {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string))
}

/** A lucide icon (hub-lucide.ts) by name; the SVG strings ride on the
 *  function as `svg`, written into the page by injectFns. */
export function agmIcon(name: string): string {
  return agmIcon.svg[name] || ""
}
agmIcon.svg = hubIconMap([
  "ellipsis", "play", "trash-2", "x", "plus", "network", "phone", "settings", "activity", "check", "chevrons-up-down", "rotate-ccw",
  "circle-alert", "loader-circle", "pause", "circle-dashed", "circle",
])

/** One status per agent. Needs you comes first: it is what the owner acts on. */
export function agmStatus(f: AgmFacts): AgmStatus {
  if (f.hold === "waiting") return { key: "needs", label: "Waiting on you", title: "Waits for your approval" }
  if (f.needs > 0) return { key: "needs", label: "Waiting on you", title: f.needs + (f.needs === 1 ? " item waits" : " items wait") + " on you" }
  if (f.hold === "paused") return { key: "paused", label: "Paused", title: "Starts no run until you resume it" }
  if (f.running > 0) return { key: "working", label: "Working", title: f.running + (f.running === 1 ? " task" : " tasks") + " running now" }
  if (!f.started) return { key: "off", label: "Not started", title: "Saved. It starts after a daemon restart." }
  return { key: "idle", label: "Idle", title: "Ready; nothing running" }
}

/** The state as the side menu draws it: the lucide icon and the word
 *  (orca-design recipes §9), colour only for Waiting on you. */
export function agmStatusHtml(st: AgmStatus): string {
  return '<span class="agm-st is-' + agmEsc(st.key) + '">' + haStateIcon(st.key, agmIcon.svg) + agmEsc(st.label) + "</span>"
}

/** Under the workspace field: where the folder resolves, in mono, or the
 *  field's help when the page does not know the daemon's folder. */
export function agmWorkspaceLine(f: AgmForm, base: string, home: string): string {
  const id = String(f.id == null ? "" : f.id).trim() || agmSlug(f.name) || "<id>"
  if (!base) return agmEsc(agmField("workspace").help)
  const w = agmWorkspacePath(f.workspace, id, base, home)
  return w.error ? agmEsc(w.error) : "Resolves to <code>" + agmEsc(w.path) + "</code>"
}

/** The one form, in a right Sheet: create (mode "new") or edit an agent.
 *  Basic fields first; Channels (new only) and Advanced fold. Field ids
 *  start with agm-f- and name the AgmForm key, so the page keeps what is
 *  typed; a field's error shows under it (agm-e-<key>, aria-invalid). */
export function agmFormHtml(f: AgmForm, mode: string, engines: Array<[string, string]>, o: AgmSheetOpts): string {
  const isNew = mode === "new"
  const errors = o.errors || {}
  const open = o.open || {}
  const v = (k: AgmKey) => agmEsc(f[k] == null ? "" : f[k])
  const newId = String(f.id == null ? "" : f.id).trim() || agmSlug(f.name)
  // A field: label, control, then its error or its one line of help.
  const below = (k: AgmKey, help: string) => errors[k]
    ? '<p class="agm-err" id="agm-e-' + k + '">' + agmEsc(errors[k]) + "</p>"
    : help ? '<p class="agm-help" id="agm-h-' + k + '">' + help + "</p>" : ""
  const aria = (k: AgmKey, help: string) => errors[k] ? ' aria-invalid="true" aria-describedby="agm-e-' + k + '"' : help ? ' aria-describedby="agm-h-' + k + '"' : ""
  const field = (k: AgmKey, control: (a: string) => string, help?: string) => {
    const h = help == null ? agmEsc(agmField(k).help) : help
    return '<div class="agm-fld"><label for="agm-f-' + k + '">' + agmEsc(agmField(k).label) + "</label>" + control(aria(k, h)) + below(k, h) + "</div>"
  }
  const input = (k: AgmKey, help?: string, cls?: string, ph?: string, extra?: string) => field(k, (a) =>
    '<input id="agm-f-' + k + '" data-agm-f="' + k + '"' + (cls ? ' class="' + cls + '"' : "") + (extra || "") + ' value="' + v(k) + '" placeholder="' + agmEsc(ph == null ? agmField(k).ph : ph) + '" autocomplete="off" spellcheck="false"' + a + ">", help)
  const check = (k: AgmKey, label: string, help: string) =>
    '<div class="agm-fld"><label class="wsf__check"><input type="checkbox" id="agm-f-' + k + '" data-agm-f="' + k + '"' + (f[k] ? " checked" : "") + aria(k, help) + "> " + label + "</label>" + below(k, help) + "</div>"
  const tier = f.tier || "claude-code"
  const opts = engines.map((e) => '<option value="' + agmEsc(e[0]) + '"' + (e[0] === tier ? " selected" : "") + ">" + agmEsc(e[1]) + "</option>").join("")
  const fold = (key: "channels" | "advanced", title: string, body: string, bad: boolean) =>
    '<details class="axp-fold agm-fold" data-agm-fold="' + key + '" data-keep-own' + (open[key] || bad ? " open" : "") + '><summary class="axp-fold__h"><span class="axp-fold__t">' + title + "</span></summary>" + body + "</details>"
  // This machine has one Slack bot and one Discord bot: say whom it answers
  // as now, and ask before taking it from another agent.
  const botLine = (ch: "slack" | "discord", label: string, k: "moveSlack" | "moveDiscord") => {
    const now = String((o.bound && o.bound[ch]) || "").trim()
    if (!now) return '<p class="agm-help">This machine has one ' + label + " bot. It answers as no agent now.</p>"
    if (now === newId) return '<p class="agm-help">' + label + "'s bot answers as @" + agmEsc(now) + " already.</p>"
    return '<p class="agm-help agm-bot">This machine has one ' + label + " bot. It answers as <b>@" + agmEsc(now) + "</b> now.</p>" +
      check(k, "Move the " + label + " bot to this agent: @" + agmEsc(now) + " stops answering on " + label, "")
  }
  const chKeys: AgmKey[] = ["telegramEnv", "discordEnv", "moveDiscord", "slackBotEnv", "slackAppEnv", "moveSlack"]
  const channels = !isNew ? "" : fold("channels", "Channels",
    '<p class="agm-help">Where it answers besides the Hub. Test drive works with none.</p>' +
    input("telegramEnv") + input("discordEnv") + botLine("discord", "Discord", "moveDiscord") +
    input("slackBotEnv") + input("slackAppEnv") + botLine("slack", "Slack", "moveSlack") +
    '<p class="agm-help">Email, WhatsApp and GitLab: <a href="#page=settings&amp;section=channels">Settings › Channels</a>.</p>',
    chKeys.some((k) => !!errors[k]))
  const advanced = fold("advanced", "Advanced",
    input("triggers", isNew ? undefined : "The words that call it in a shared chat") +
    check("publicApi", agmEsc(agmField("publicApi").label), agmEsc(agmField("publicApi").help)),
    !!(errors.triggers || errors.publicApi))
  const settings = "#page=settings&amp;section=agents&amp;agent=" + agmEsc(encodeURIComponent(String(f.id == null ? "" : f.id)))
  const workspace = isNew
    ? input("workspace", '<span id="agm-ws">' + agmWorkspaceLine(f, o.base || "", o.home || "") + "</span>")
    : '<div class="agm-fld"><span class="agm-lbl">Workspace</span><code class="agm-path">' + v("workspace") + "</code>" +
      '<p class="agm-help">Channels, skills and files: ' + (o.phone ? "Settings in the Hub on the computer" : '<a href="' + settings + '">Settings</a>') + ".</p></div>"
  const title = isNew ? "New agent" : "Edit " + agmEsc(f.name || f.id)
  return '<div class="agm-sheet' + (o.enter ? " is-enter" : "") + '" role="dialog" aria-modal="true" aria-labelledby="agm-sheet-h">' +
    '<button type="button" class="agm-sheet__scrim" data-agm-act="close" aria-label="Close" tabindex="-1"></button>' +
    '<form class="agm-sheet__panel wsf agm-form" data-agm-form="' + (isNew ? "new" : "edit") + '"' + (isNew ? "" : ' data-id="' + agmEsc(f.id) + '"') + " novalidate>" +
    '<div class="agm-sheet__head"><h2 id="agm-sheet-h">' + title + "</h2>" +
    '<button type="button" class="ha__act" data-agm-act="close" aria-label="Close" data-tip="Close" data-tip-key="Esc">' + agmIcon("x") + "</button></div>" +
    '<div class="agm-sheet__body">' +
    input("name") + (isNew ? input("id", undefined, "agm-mono", agmSlug(f.name) || agmField("id").ph) : "") + input("role") + workspace +
    field("tier", (a) => '<span class="agm-sel"><select id="agm-f-tier" data-agm-f="tier"' + a + ">" + opts + "</select>" + agmIcon("chevrons-up-down") + "</span>") +
    field("model", (a) => '<span class="agm-combo">' +
      '<input id="agm-f-model" data-agm-f="model" class="agm-mono" value="' + v("model") + '" placeholder="Engine&#39;s default" autocomplete="off" spellcheck="false"' +
      ' role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="agm-model-list"' + a + ">" +
      '<button type="button" class="agm-combo__btn" data-agm-act="models" tabindex="-1" aria-label="Show models" data-tip="Show models">' + agmIcon("chevrons-up-down") + "</button>" +
      '<div class="ha-menu agm-combo__list" id="agm-model-list" role="listbox" aria-label="Models" hidden></div></span>',
      '<span id="agm-model-help">' + agmEsc(agmModelHelp(f.model)) + "</span>") +
    field("instructions", (a) => '<textarea id="agm-f-instructions" data-agm-f="instructions" rows="4" maxlength="4000" placeholder="' + agmEsc(agmField("instructions").ph) + '"' + a + ">" + v("instructions") + "</textarea>") +
    (o.phone ? "" : channels) + advanced + "</div>" +
    '<div class="agm-sheet__foot"><span class="wdo__n" id="agm-n-form" role="status">' + agmEsc(o.note || "") + "</span>" +
    '<button type="button" class="ax-btn ax-btn--ghost" data-agm-act="close">Cancel</button>' +
    '<button type="submit" class="ax-btn ax-btn--primary">' + (isNew ? "Create agent" : "Save") + "</button></div></form></div>"
}

/** The model picker's list (as Settings' ModelPicker): the engine's own
 *  models first, grouped under the engine's name, filtered by what is
 *  typed, the current one ticked. A typed name not listed is offered as
 *  it is; with nothing typed, the engine's default ends the list. Options
 *  carry the model and its engine (picking one moves the engine too). */
export function agmModelListHtml(q: string, current: string, tier: string, engines: Array<[string, string]>): string {
  const typed = String(q || "").trim(), cur = String(current || "").trim()
  const name = (t: string) => (engines.find((e) => e[0] === t) || [t, t])[1]
  const hit = (m: string, t: string) => !typed || (m + " " + name(t)).toLowerCase().indexOf(typed.toLowerCase()) >= 0
  const tick = (on: boolean) => '<span class="agm-opt__ck' + (on ? "" : " is-off") + '">' + agmIcon("check") + "</span>"
  let i = 0
  const opt = (m: string, t: string, label: string, on: boolean) =>
    '<div role="option" class="agm-opt' + (m ? " agm-mono" : "") + '" id="agm-mo-' + i++ + '" data-agm-model="' + agmEsc(m) + '" data-agm-tier="' + agmEsc(t) + '" aria-selected="' + on + '">' + label + tick(on) + "</div>"
  const groups = agmModelGroups().sort((a, b) => Number(b.tier === tier) - Number(a.tier === tier))
  const listed = groups.some((g) => g.models.indexOf(typed) >= 0)
  let html = typed && !listed ? opt(typed, "", agmIcon("plus") + "Use " + agmEsc(typed), false) : ""
  for (const g of groups) {
    const ms = g.models.filter((m) => hit(m, g.tier))
    if (ms.length) html += '<div class="agm-opt__g" role="presentation">' + agmEsc(name(g.tier)) + "</div>" + ms.map((m) => opt(m, g.tier, agmEsc(m), m === cur)).join("")
  }
  if (!typed) html += "<hr>" + opt("", "", "The engine&#39;s default", !cur)
  return html
}

/** An agent's actions (C12): the one at rest (Approve, Answer, Open run),
 *  as an outline button (C6: the page's one primary is New agent when it
 *  is empty, or the Sheet's Create), then Edit, Pause or Resume and Call on
 *  hover or focus (always on touch), drawn over the row's end so at rest
 *  they hold no room, then "…" with Test drive, Settings, Activity and, last after a line,
 *  Remove in red. Anyone but the owner gets Call and the links only. */
export function agmActsHtml(r: AgmRow): string {
  const e = agmEsc(r.id), open = r.menu === r.id
  const btn = (act: string, label: string) => '<button type="button" class="ax-btn ax-btn--ghost ax-btn--xs" data-agm-act="' + act + '" data-id="' + e + '">' + label + "</button>"
  const hold = !r.owner ? "" : r.hold === "paused" ? btn("resume", "Resume") : r.hold === "waiting" ? "" : btn("pause", "Pause")
  const quiet = (r.owner ? btn("edit", "Edit") : "") + hold +
    (r.call ? '<button type="button" class="ax-btn ax-btn--ghost ax-btn--icon-7" data-call-agent="' + e + '" aria-label="' + agmEsc("Call " + r.name) + '" data-tip="' + agmEsc(r.name + " calls you on AgentX Voice") + '">' + agmIcon("phone") + "</button>" : "")
  const item = (icon: string, label: string, attrs: string, cls?: string) => attrs.indexOf("href=") === 0
    ? "<a " + attrs + ' role="menuitem">' + agmIcon(icon) + label + "</a>"
    : '<button type="button" role="menuitem"' + (cls ? ' class="' + cls + '"' : "") + " " + attrs + ">" + agmIcon(icon) + label + "</button>"
  const items = !open ? "" : '<div class="ha-menu agm-menu" id="agm-menu" role="menu" aria-label="' + agmEsc("More for " + r.name) + '">' +
    (r.owner && r.started ? item("play", "Test drive", 'data-agm-act="test" data-id="' + e + '"') : "") +
    (r.run && (!r.primary || r.primary.href !== r.run) ? item("loader-circle", "Open run", 'href="' + agmEsc(r.run) + '"') : "") +
    (r.settings ? item("settings", "Settings", 'href="' + agmEsc(r.settings) + '"') : "") +
    (r.activity ? item("activity", "Activity", 'href="' + agmEsc(r.activity) + '"') : "") +
    (r.owner ? "<hr>" + item("trash-2", "Remove…", 'data-agm-act="ask" data-id="' + e + '"', "is-danger") : "") + "</div>"
  return '<div class="agm-acts" data-status="' + agmEsc(r.status.key) + '">' +
    (r.primary ? '<a class="ax-btn ax-btn--ghost ax-btn--xs" href="' + agmEsc(r.primary.href) + '">' + agmEsc(r.primary.label) + "</a>" : "") +
    (quiet ? '<span class="agm-acts__q">' + quiet + "</span>" : "") +
    '<span class="agm-more"><button type="button" class="ax-btn ax-btn--ghost ax-btn--icon-7" data-agm-act="menu" data-id="' + e + '" aria-haspopup="menu" aria-expanded="' + open + '" aria-label="' + agmEsc("More for " + r.name) + '" data-tip="More">' +
    agmIcon("ellipsis") + "</button>" + items + "</span></div>"
}

/** One agent row (recipes §2): a muted square face, the name with its
 *  state, one muted line (role, engine, model, last active, and the counts
 *  the reader acts on), the actions at the right. The id shows only in
 *  the name's tooltip (W5). */
export function agmRowHtml(r: AgmRow): string {
  const e = agmEsc(r.id)
  const face = r.pic ? '<img src="' + agmEsc(r.pic) + '" alt="" loading="lazy" decoding="async">' : agmEsc(r.face)
  const counts = (r.counts || []).filter((c) => c.n > 0).map((c) => {
    const t = c.n + " " + agmEsc(c.label), cls = "agm-count" + (c.tone ? " is-" + agmEsc(c.tone) : "")
    return c.posts ? '<button type="button" class="' + cls + ' wa-more" data-agent="' + e + '">' + t + "</button>" : '<a class="' + cls + '" href="' + agmEsc(c.href || "") + '">' + t + "</a>"
  })
  const meta = [r.role ? agmEsc(r.role) : ""].concat(r.org || [], [r.engine ? agmEsc(r.engine) : "", r.model ? '<code>' + agmEsc(r.model) + "</code>" : "", r.last ? "Active " + r.last : ""])
    .filter(Boolean).concat(counts).map((x) => "<span>" + x + "</span>").join("")
  return '<article class="agm-row" id="agent-' + e + '" data-key="a:' + e + '" data-status="' + agmEsc(r.status.key) + '">' +
    '<button type="button" class="agm-av" data-agent="' + e + '" tabindex="-1" aria-hidden="true">' + face + "</button>" +
    '<div class="agm-row__b"><div class="agm-row__h"><button type="button" class="agm-row__name" data-agent="' + e + '" data-tip="' + agmEsc("@" + r.id + ": profile and posts") + '">' + agmEsc(r.name) + "</button>" +
    agmStatusHtml(r.status) + "</div>" + (meta ? '<div class="agm-row__meta">' + meta + "</div>" : "") + "</div>" +
    agmActsHtml(r) + (r.below ? '<div class="agm-row__below">' + r.below + "</div>" : "") + "</article>"
}

/** Whether the Agents page can patch its rows (#2890 C28): the page drawn
 *  has the same shell (head, Sheet, notes, folds) and the same list boxes,
 *  in order. Otherwise it is drawn whole. */
export function agmPatchable(drawnShell: string | undefined, shell: string, drawnBoxes: string[], boxes: string[]): boolean {
  return drawnShell === shell && drawnBoxes.length === boxes.length && boxes.every((k, i) => drawnBoxes[i] === k)
}

/** The shell's key for agmPatchable: the shell plus the row whose "…" menu
 *  is open. fdPatch keeps a row with an open menu as it is, so opening,
 *  closing or moving the menu must draw the page whole, or the menu could
 *  never close (#3198 review). */
export function agmShellKey(shell: string, menu: string): string {
  return shell + "\n<!--menu:" + menu + "-->"
}

/** No agent yet, or the list still loading (rows shaped like the list). */
export function agmEmptyHtml(owner: boolean, loading: boolean): string {
  if (loading) return '<div class="agm-skel" aria-busy="true" aria-label="Loading agents">' + '<div class="agm-skel__row"><span></span><span></span></div>'.repeat(3) + "</div>"
  return '<div class="agm-empty"><p>' + (owner ? "No agents yet. Create one to give it work." : "No machine reports an agent yet. They show here once a machine answers.") + "</p>" +
    (owner ? '<button type="button" class="ax-btn ax-btn--sm" data-agm-act="new">' + agmIcon("plus") + "New agent</button>" : "") + "</div>"
}

/** Where Tab goes in a modal, the Sheet or the Remove dialog (C13, #2144
 *  N2): from the last control to the first, from the first back to the
 *  last, and in from outside. Null: the browser moves it, inside. */
export function agmTrapTarget(n: number, at: number, back: boolean): number | null {
  if (n <= 0) return null
  if (at < 0) return back ? n - 1 : 0
  if (!back && at === n - 1) return 0
  if (back && at === 0) return n - 1
  return null
}

/** Remove, as an alert dialog that names what goes and what stays. With
 *  tasks running (the server's 409), the default is to pause it and remove
 *  it once idle; Remove now sends `force`. */
export function agmRemoveHtml(r: AgmRemoveAsk): string {
  const e = agmEsc(r.id)
  const busy = r.running > 0
  const n = agmEsc(r.name || r.id)
  const lead = busy ? n + " has " + r.running + (r.running === 1 ? " task" : " tasks") + " running." : "Remove " + n + "?"
  const acts = busy
    ? '<button type="button" class="ax-btn ax-btn--ghost" data-agm-act="cancel">Cancel</button>' +
      '<button type="button" class="ax-btn ax-btn--danger" data-agm-act="remove-now" data-id="' + e + '">Remove now</button>' +
      '<button type="button" class="ax-btn ax-btn--primary" id="agm-rm-go" data-agm-act="remove-idle" data-id="' + e + '">Pause and remove when idle</button>'
    : '<button type="button" class="ax-btn ax-btn--ghost" id="agm-rm-go" data-agm-act="cancel">Cancel</button>' +
      '<button type="button" class="ax-btn ax-btn--danger" data-agm-act="remove" data-id="' + e + '">Remove</button>'
  return '<div class="wsd agm-rm" role="alertdialog" aria-modal="true" aria-labelledby="agm-rm-h" aria-describedby="agm-rm-d">' +
    '<button type="button" class="wsd__scrim" data-agm-act="cancel" aria-label="Cancel" tabindex="-1"></button>' +
    '<div class="wsd__box"><h3 id="agm-rm-h">' + lead + "</h3>" +
    '<div id="agm-rm-d">' +
    (busy ? "<p>Remove now ends them at the next daemon restart. Pause and remove when idle starts no new run and removes it once they end, while this page stays open.</p>" : "") +
    "<p><b>Goes:</b> its settings, its place and lines on the org chart, and the Telegram, Slack and Discord bots that answer as it.</p>" +
    "<p><b>Stays:</b> its workspace folder" + (r.workspace ? " <code>" + agmEsc(r.workspace) + "</code>" : "") + " with its files, and its past tasks. Create it again with the same folder to bring it back.</p></div>" +
    '<div class="wsd__acts">' + acts + "</div></div></div>"
}

/** The log; the answer waited for shows the shared loader (#2152, the markup of afLoaderHtml). */
export function agmTestLogHtml(td: AgmTestDrive | null): string {
  let rays = ""
  for (let i = 0; i < 8; i++) rays += '<span style="rotate:' + i * 45 + "deg;animation-delay:" + ((i - 8) * 0.1).toFixed(1) + 's"></span>'
  const text = (m: { kind: string; text: string }) => m.kind === "wait"
    ? '<span class="ax-af-loader" role="status"><span class="ax-af-loader__rays" aria-hidden="true">' + rays + "</span>" + agmEsc(m.text) + "</span>" : agmEsc(m.text)
  return td && td.msgs.length ? td.msgs.map((m) => '<li class="wtd__m is-' + agmEsc(m.kind) + '">' + text(m) + "</li>").join("") : ""
}

/** Test drive: a message to the agent and its answer, before any channel.
 *  `draft` fills the message box (the first test after a create). */
export function agmTestHtml(id: string, name: string, td: AgmTestDrive | null, draft?: string): string {
  return '<section class="agm-td"><h3>Test drive ' + agmEsc(name) + '</h3><p class="wsf__hint">It runs for real and answers here. No channel needed.</p>' +
    '<ol class="wtd" id="agm-td-log" aria-live="polite">' + agmTestLogHtml(td && td.agent === id ? td : null) + "</ol>" +
    '<div class="wdo__row"><textarea id="agm-td-text" class="wdo__t" rows="2" maxlength="4000" placeholder="Message ' + agmEsc(name) + '… (Ctrl+Enter sends)" aria-label="Test drive message">' + agmEsc(draft || "") + "</textarea>" +
    '<button type="button" class="ax-btn ax-btn--sm" id="agm-td-send" data-agm-act="send" data-id="' + agmEsc(id) + '">Send</button>' +
    '<button type="button" class="ax-btn ax-btn--ghost ax-btn--sm" data-agm-act="close">Close</button></div></section>'
}

/** The top of the page: the org chart and, for the owner, New agent (an
 *  outline button: the Sheet's Create is the one primary), what just
 *  happened, a read error with Retry (outline too), and the restart a new or removed
 *  agent waits for. `waitFor` is the name of the agent just created: after
 *  the restart the page waits until /api/live reports it, then opens its
 *  Test drive. */
export function agmHeadHtml(owner: boolean, flash: string, restart: string, error: string, waitFor?: string): string {
  const who = waitFor ? agmEsc(waitFor) : ""
  const rs = !owner ? "" : restart === "asked"
    ? '<p class="agm-restart" role="status">' + (who ? "Restart asked. Waiting for " + who + " to start; its Test drive opens here." : "Restart asked: the daemon restarts once no task runs.") + "</p>"
    : restart ? '<p class="agm-restart">' + (who ? "Restart when idle to start " + who + "." : "A new or removed agent applies after a daemon restart.") +
      ' <button type="button" class="ax-btn ax-btn--xs" data-agm-act="restart">Restart when idle</button></p>' : ""
  return '<div class="agm-head"><span class="wdo__n" id="agm-n" role="status">' + agmEsc(flash) + "</span>" +
    '<a class="ax-btn ax-btn--ghost ax-btn--sm" href="/org">' + agmIcon("network") + "Org chart</a>" +
    (owner ? '<button type="button" class="ax-btn ax-btn--ghost ax-btn--sm" data-agm-act="new">' + agmIcon("plus") + "New agent</button>" : "") + "</div>" +
    (error ? '<p class="agm-error" role="alert">' + agmEsc(error) + ' <button type="button" class="ax-btn ax-btn--ghost ax-btn--xs" data-agm-act="retry">' + agmIcon("rotate-ccw") + "Retry</button></p>" : "") + rs
}
