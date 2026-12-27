// The Hub's desktop status bar (#2101 P9a, R23, R25, R28). The engines in
// use, their plan limits and the agents drop-down are hub-status-usage.ts.
// We never present a guessed percentage as usage, and never write "not
// known" (the owner 11-25). R25 (Orca's bottom bar): each item has an icon, and
// the CLI drop-down switches the engine of the agent in view; R23: the
// light/dark switch lives here, not in the side menu.

import { icon } from "../icons"
import { tip } from "../components"
import { HUB_USAGE_POP_HTML } from "./hub-status-usage"
import { hubPanelResetHtml } from "./hub-panels"

/** A CLI sign-in under way or just ended (cli-account-login.ts LoginView). */
export interface HubAccountLogin {
  name: string; state: "running" | "done" | "failed"; url?: string; wantsCode: boolean; error?: string
  pending?: boolean; added?: string; email?: string; terminal?: string
  /** #2113 D8: the login was already listed under `added`; no row was made. */
  already?: boolean
}

/** One provider row of the account picker (#2101 P9b): what GET /api/admin/hub/accounts returns. */
export interface HubAccountsProvider {
  provider: string; label: string; envVar: string; signIn: string; active: string
  /** False: the CLI signs in only in a terminal (Antigravity, #2348); the row shows how. */
  inAppSignIn?: boolean
  profiles: Array<{
    name: string; dir: string; exists: boolean
    /** #2113 D2: the login email and plan, from the CLI (owner only). */
    email?: string; plan?: string
    /** #2113 A2: from the CLI, read when the picker opens (5-min cache). */
    signIn?: "signed-in" | "signed-out" | "unknown"
    /** #2113 A3: the CLI's sign-in under way for this account, if any. */
    login?: HubAccountLogin | null
  }>
  /** #2113 D1: the new account being signed in from Add account, shown in the pop-up. */
  adding?: HubAccountLogin | null
  /** Auto switch (#2351): on, offered for this provider, and the last switch AgentX made. */
  auto?: boolean; autoAvailable?: boolean
  /** Plan usage reading is off: the auto switch cannot tell which account has room (#2634 review S4). */
  usageOff?: boolean
  lastSwitch?: { from: string; to: string; why: string; at: number }
}

/** The line under the auto switch box: the last switch AgentX made, names only. */
export function hubAutoSwitchText(p: HubAccountsProvider): string {
  const ls = p.lastSwitch
  if (!ls) return p.auto ? "No automatic switch yet." : ""
  const at = new Date(ls.at)
  const when = at.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })
  return "Switched " + ls.from + " → " + ls.to + " at " + when + ": " + ls.why + "."
}

/** The newest move of an agent to another CLI (#2351 PR 4): GET /api/admin/hub/accounts `lastMove`. Names only. */
export interface HubLastMove { agent: string; to: string; label: string; model: string; why: string; at: number }

/** The line for the last CLI move: short for the bar, long (why and when) for its tooltip and the picker. */
export function hubLastMoveText(m: HubLastMove, long: boolean, now: number = Date.now()): string {
  if (!long) {
    const s = Math.max(0, Math.round((now - m.at) / 1000))
    const ago = s < 60 ? "now" : (s < 3600 ? Math.floor(s / 60) + "m" : s < 86400 ? Math.floor(s / 3600) + "h" : Math.floor(s / 86400) + "d") + " ago"
    return m.agent + " on " + m.label + " (auto), " + ago
  }
  const when = new Date(m.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })
  return "Moved " + m.agent + " to " + m.label + " (" + m.model + ") at " + when + ": " + m.why + ". It goes back on its next new chat."
}

/** The bar's short line: each provider's active profile, then the last CLI move. */
export function hubAccountsText(view: HubAccountsProvider[], move?: HubLastMove | null): string {
  return view.map((p) => p.label + ": " + hubAccountLabel(view, p.provider, p.active) + (p.auto ? " (auto)" : ""))
    .concat(move ? [hubLastMoveText(move, false)] : []).join(" · ")
}

/** What the owner sees for an account (#2113 D7): its login email, else its name. */
export function hubAccountLabel(view: HubAccountsProvider[] | null, provider: string, name: string): string {
  const p = (view || []).find((x) => x.provider === provider)
  const x = p && p.profiles.find((y) => y.name === name)
  return (x && x.email) || name
}

/** Some account's sign-in is waiting on the browser: the picker reads again soon. */
export function hubAccountsLoginRunning(view: HubAccountsProvider[]): boolean {
  return view.some((p) => p.adding?.state === "running" || p.profiles.some((x) => x.login?.state === "running"))
}

/** The owner is typing in the picker (a sign-in code, a new account): a read
 *  that comes back on its own must not repaint over it (#2629 review B1). */
export function hubAccountsTyping(pop: { contains(n: unknown): boolean; querySelectorAll(sel: string): ArrayLike<{ value?: string }> }, active: { tagName?: string; type?: string } | null): boolean {
  if (active && active.tagName === "INPUT" && active.type !== "radio" && pop.contains(active)) return true
  const typed = pop.querySelectorAll("[data-hsa-code] input")
  for (let i = 0; i < typed.length; i++) if (typed[i].value) return true
  return false
}

/** The sign-in box under an account row while its CLI sign-in runs or just ended (#2113 A3). */
export function hubAccountLoginHtml(provider: string, x: HubAccountsProvider["profiles"][number], esc: (s: string) => string): string {
  const l = x.login
  if (!l) return ""
  const who = ' data-hsa-p="' + esc(provider) + '" data-name="' + esc(x.name) + '"'
  if (l.state === "done") return '<p class="hsa__note is-ok">Signed in. Pick ' + esc(x.email || x.name) + " to use it for new runs.</p>"
  if (l.state === "failed") return '<p class="hsa__note is-err">Not signed in: ' + esc(l.error || "the sign-in ended") + '. <button type="button" class="hsa__rm" data-hsa-login' + who + ">Try again</button></p>"
  return '<div class="hsa__login">' +
    '<p class="hsa__note is-wait">Waiting for you to sign in, in the browser.' + (l.url ? ' <a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">Open the sign-in page</a>' : "") + "</p>" +
    (l.wantsCode ? '<form class="hsa__code" data-hsa-code' + who + '><input name="code" autocomplete="off" spellcheck="false" placeholder="Code from the sign-in page" aria-label="Code from the sign-in page" required><button type="submit" class="ax-btn ax-btn--ghost">Send code</button></form>' : "") +
    '<button type="button" class="hsa__rm" data-hsa-cancel' + who + ">Cancel</button></div>"
}

/** The icons the picker draws, by name (hubIconMap in the page script). */
export type HubAccountIcons = Partial<Record<"check" | "plus" | "external-link" | "loader-circle", string>>

/**
 * The picker (#2113 D1–D4): per vendor, the account in use first and marked,
 * each other account one click away, its login email as the row's name.
 * Folders and variable names wait behind Details. Add account opens the
 * sign-in pop-up (hubAccountDialogHtml); no name or folder is asked.
 * The last move to another CLI (#2351 PR 4) closes the picker; its setting
 * is in Settings › Machine.
 */
export function hubAccountsHtml(view: HubAccountsProvider[], esc: (s: string) => string, ic: HubAccountIcons = {}, move?: HubLastMove | null): string {
  return '<p class="hsa__lead">New runs use the account in use. A run already going keeps its account. AgentX never reads the token.</p>' +
    view.map((p) => {
      const rows = p.profiles.slice().sort((a, b) => (b.name === p.active ? 1 : 0) - (a.name === p.active ? 1 : 0))
      return '<section class="hsa__p" aria-label="' + esc(p.label) + ' accounts"><div class="hsa__h"><b>' + esc(p.label) + '</b>' +
        (p.inAppSignIn !== false ? '<button type="button" class="ax-btn ax-btn--ghost hsa__new" data-hsa-new="' + esc(p.provider) + '">' + (ic.plus || "") + 'Add account</button>' : "") + '</div>' +
        rows.map((x) => {
          const on = x.name === p.active, running = x.login?.state === "running"
          const sub = [on ? "In use" : "", x.plan ? x.plan.charAt(0).toUpperCase() + x.plan.slice(1) : "", x.signIn === "signed-in" && !x.email ? "Signed in" : ""].filter(Boolean).join(" · ")
          return '<div class="hsa__row"' + (on ? " data-active" : "") + '>' +
            '<button type="button" class="hsa__pick" data-hsa-use="' + esc(p.provider) + '" data-name="' + esc(x.name) + '" aria-pressed="' + on + '"' + (on ? ' aria-current="true"' : "") + ' title="' + (on ? "In use for new runs" : "Use for new runs") + '">' +
            '<span class="hsa__mark">' + (on ? ic.check || "" : "") + '</span>' +
            '<span class="hsa__who"><span class="hsa__email">' + esc(x.email || x.name) + '</span>' +
            (sub || x.signIn === "signed-out" ? '<span class="hsa__sub">' + esc(sub) + (x.signIn === "signed-out" ? (sub ? " · " : "") + '<em class="hsa__miss">Signed out</em>' : "") + '</span>' : "") +
            '</span></button>' +
            '<span class="hsa__acts">' +
            (x.signIn === "signed-out" && !running && p.inAppSignIn !== false ? '<button type="button" class="hsa__rm" data-hsa-login data-hsa-p="' + esc(p.provider) + '" data-name="' + esc(x.name) + '">Sign in</button>' : "") +
            (x.name === "default" ? "" : '<button type="button" class="hsa__rm hsa__rm--quiet" data-hsa-rm="' + esc(p.provider) + '" data-name="' + esc(x.name) + '" aria-label="Remove ' + esc(x.email || x.name) + '">Remove</button>') +
            '</span></div>' + hubAccountLoginHtml(p.provider, x, esc) +
            (x.signIn === "signed-out" && p.inAppSignIn === false ? '<p class="hsa__note">Sign in from a terminal: <code>' + esc(p.signIn.replace("<dir>", x.dir)) + '</code></p>' : "")
        }).join("") +
        '<details class="hsa__det"><summary>Details</summary><p class="hsa__note">Each account is a folder the CLI keeps its sign-in in, set with <code>' + esc(p.envVar) + '</code>.</p><dl>' +
        rows.map((x) => '<dt>' + esc(x.name) + '</dt><dd><code>' + esc(x.dir) + '</code></dd>').join("") + '</dl></details>' +
        (p.autoAvailable ? '<label class="hsa__auto"><input type="checkbox" data-hsa-auto="' + esc(p.provider) + '"' + (p.auto ? " checked" : "") + '>' +
          '<span>Switch automatically when this account is held, to another signed-in account with room</span></label>' +
          (p.usageOff ? '<p class="hsa__note is-wait">Plan usage reading is off in Settings, so AgentX cannot tell which account has room: no automatic switch happens.</p>' : "") +
          (hubAutoSwitchText(p) ? '<p class="hsa__note">' + esc(hubAutoSwitchText(p)) + '</p>' : "") : "") +
        '</section>'
    }).join("") +
    (move ? '<p class="hsa__note">' + esc(hubLastMoveText(move, true)) + '</p>' : "") +
    '<p class="hsa__note" id="hsa-note" role="status"></p>'
}

/**
 * The sign-in pop-up's body for a new account (#2113 D1, D2): the link to
 * open, a code box when the CLI asks, Cancel. Done closes the pop-up (the
 * page script does that); failed says why with Try again.
 */
export function hubAccountDialogHtml(p: Pick<HubAccountsProvider, "provider" | "label">, l: HubAccountLogin | null | undefined, esc: (s: string) => string, ic: HubAccountIcons = {}): string {
  const who = ' data-hsa-p="' + esc(p.provider) + '" data-name="' + esc(l ? l.name : "") + '"'
  const head = '<h2 class="ax-dialog__t" id="hsa-dlg-t">Sign in to ' + esc(p.label) + '</h2>'
  const cancel = '<button type="button" class="ax-btn ax-btn--ghost" data-hsa-dlg-cancel' + who + '>Cancel</button>'
  if (!l) return head + '<p class="ax-dialog__d hsa-dlg__wait">' + (ic["loader-circle"] || "") + 'Opening the sign-in…</p><div class="ax-dialog__f">' + cancel + '</div>'
  if (l.state === "failed") return head + '<p class="ax-dialog__d is-err" role="alert">Not signed in: ' + esc(l.error || "the sign-in ended") + '.</p>' +
    '<div class="ax-dialog__f"><button type="button" class="ax-btn ax-btn--ghost" data-hsa-dlg-close>Close</button><button type="button" class="ax-btn ax-btn--primary" data-hsa-new="' + esc(p.provider) + '">Try again</button></div>'
  if (l.state === "done") return head + '<p class="ax-dialog__d is-ok" role="status">' + (l.already ? (l.email ? esc(l.email) : "This account") + " is already connected." : "Signed in" + (l.email ? " as " + esc(l.email) : "") + ".") + '</p>'
  return head +
    '<p class="ax-dialog__d">' + (l.url ? "Finish signing in on the page that opens. This closes by itself when you are done." : l.terminal ? "This CLI signs in only in a terminal. Run this, sign in, and this closes by itself:" : "Opening the sign-in…") + '</p>' +
    (l.terminal && !l.url ? '<pre class="hsa-dlg__cmd"><code>' + esc(l.terminal) + '</code></pre>' : "") +
    (l.wantsCode ? '<form class="hsa__code hsa-dlg__code" data-hsa-code' + who + '><input name="code" autocomplete="off" spellcheck="false" placeholder="Code from the sign-in page" aria-label="Code from the sign-in page" required><button type="submit" class="ax-btn ax-btn--ghost">Send code</button></form>' : "") +
    '<p class="hsa__note is-wait hsa-dlg__wait">' + (ic["loader-circle"] || "") + 'Waiting for you to finish in the browser…</p>' +
    '<div class="ax-dialog__f">' + cancel + (l.url ? '<a class="ax-btn ax-btn--primary" href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer">' + (ic["external-link"] || "") + 'Open sign-in page</a>' : "") + '</div>'
}

/** The engines an agent can run on, as Settings names them (wall-settings.client.ts
 *  ST_ENGINES). A function, not a const, so it ships to the browser with injectFns. */
export function hubEngines(): Array<[string, string]> {
  return [["claude-code", "Claude Code"], ["codex-cli", "Codex CLI"], ["opencode", "OpenCode"], ["sdk", "Anthropic API (SDK)"], ["orchestrator", "Orchestrator"]]
}

/** One agent the CLI drop-down can switch: from the live snapshot. */
export interface HubCliAgent { id: string; name: string; tier: string; node?: string; pendingTier?: string; running?: number }

export function hubRunsWord(n: number): string {
  return n === 1 ? "its 1 running job ends" : n > 1 ? "its " + n + " running jobs end" : "its running jobs end"
}

/** The note after a Switch: at once for an idle agent; a busy one switches
 *  when its running jobs end, and new runs wait till then (#2101 B2). */
export function hubCliSavedText(a: HubCliAgent, picked: string): string {
  const to = hubEngineName(picked)
  if (!(a.running && a.running > 0)) return "Saved. " + a.name + "'s next run uses " + to + "."
  return "Saved. " + a.name + " switches to " + to + " when " + hubRunsWord(a.running) + ". New runs wait and start on " + to + "."
}

/** The waiting line under the agent while a switch has not landed yet (#2101 B2). */
export function hubCliWaitText(a: HubCliAgent): string {
  if (!a.pendingTier || a.pendingTier === a.tier) return ""
  return "Waiting to switch: " + hubEngineName(a.tier) + " → " + hubEngineName(a.pendingTier) + " when " + hubRunsWord(a.running || 0) + ". Pick " + hubEngineName(a.tier) + " again to cancel the wait."
}

/** An engine's name; an engine we do not list keeps its own id. */
export function hubEngineName(tier: string): string {
  const e = hubEngines().find(([k]) => k === (tier || "claude-code"))
  return e ? e[1] : tier
}

/** The drop-down button's words: the agent in view and its engine. */
export function hubCliText(a: HubCliAgent | null | undefined): string {
  if (!a) return "CLI · pick an agent"
  const wait = a.pendingTier && a.pendingTier !== a.tier
  return hubEngineName(a.tier) + (wait ? " → " + hubEngineName(a.pendingTier!) + " (waiting)" : "") + " · " + a.name
}

/** The CLI drop-down (R25): which agent, then one choice per engine, then Save.
 *  `icon(tier)`, when given, puts the engine's own logo before its name
 *  (engine-icons.ts, #2272). */
export function hubCliHtml(list: HubCliAgent[], cur: string, note: { kind: string; text: string }, esc: (s: unknown) => string, icon?: (tier: string) => string): string {
  const a = list.find((x) => x.id === cur) || null
  const opts = '<option value="">Pick an agent</option>' + list.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === cur ? " selected" : "") + ">" + esc(x.name) + (x.node ? " · " + esc(x.node) : "") + "</option>").join("")
  const next = a ? a.pendingTier || a.tier || "claude-code" : ""
  const engines = a ? hubEngines().map(([k, label]) => '<label class="hsc__eng"><input type="radio" name="hsc-eng" value="' + esc(k) + '"' + (k === next ? " checked" : "") + ">" + (icon ? icon(k) : "") + "<span>" + esc(label) + "</span></label>").join("") : ""
  const wait = a ? hubCliWaitText(a) : ""
  return '<p class="hsa__lead">The engine this agent\'s next run uses. A run already going keeps its engine; a busy agent switches when its running jobs end.</p>' +
    '<label class="hsc__who">Agent <select data-hsc-agent aria-label="Agent">' + opts + "</select></label>" +
    (wait ? '<p class="hsa__note is-wait" data-hsc-wait>' + esc(wait) + "</p>" : "") +
    (a ? '<fieldset class="hsa__p"><legend>Engine</legend>' + engines + "</fieldset>" +
      '<div class="hsc__acts"><button type="button" class="ax-btn" data-hsc-save>Switch</button></div>' : "") +
    '<p class="hsa__note' + (note.kind ? " is-" + esc(note.kind) : "") + '" role="status">' + esc(note.text) + "</p>"
}

/** The connection chip's words and state (R25): what the last live read said. */
export function hubConnState(o: { live: boolean; error: boolean; online: boolean }): { state: string; text: string } {
  if (!o.online) return { state: "off", text: "Offline" }
  if (o.error) return { state: "err", text: "Reconnecting…" }
  if (!o.live) return { state: "wait", text: "Connecting…" }
  return { state: "ok", text: "Connected" }
}

// Lucide, 14 px in this dense bar (icons.ts).
const HS_ICON = {
  node: icon("monitor", 14),
  agents: icon("bot", 14),
  cli: icon("terminal", 14),
  theme: icon("contrast", 14),
  tag: icon("tag", 14),
  down: icon("chevron-down", 14, "hs__chev"),
}

export const HUB_STATUS_HTML = `<footer class="hs" id="hub-status" aria-label="Hub status">
  <span class="hs__conn" id="hs-conn" data-state="wait" role="status"><i class="hs__dot" aria-hidden="true"></i><span id="hs-conn-t">Connecting…</span></span>
  <span class="hs__i" id="hs-node" ${tip("The machines this Hub reads")} hidden>${HS_ICON.node}<span id="hs-node-t"></span></span>
  <button type="button" class="hs__btn hsu__trig" id="hs-running-i" data-hsu-pop="agents" aria-haspopup="true" aria-expanded="false" aria-controls="hsu-pop" hidden>${HS_ICON.agents}<span id="hs-running"></span>${HS_ICON.down}</button>
  <span class="hsu" id="hs-engines"></span>
  <span class="hs__gap"></span>
  <button type="button" class="hs__btn hs__acct" id="hs-acct" aria-expanded="false" aria-controls="hs-acct-pop" hidden>Accounts</button>
  <button type="button" class="hs__btn" id="hs-cli" aria-haspopup="dialog" aria-expanded="false" aria-controls="hs-cli-pop" ${tip("Switch the CLI of the agent in view")} hidden><span id="hs-cli-i" class="hs__eng">${HS_ICON.cli}</span><span id="hs-cli-t">CLI</span>${HS_ICON.down}</button>
  ${hubPanelResetHtml()}
  <button type="button" class="hs__btn" data-wall-theme ${tip("Light / dark")} aria-label="Switch light or dark">${HS_ICON.theme}<span>Theme</span></button>
  <span class="hs__i" id="hs-version-i" hidden>${HS_ICON.tag}<span id="hs-version"></span></span>
</footer>
<section class="hsa" id="hs-acct-pop" aria-label="CLI accounts for new runs" hidden></section>
<section class="hsa hsc" id="hs-cli-pop" aria-label="Switch the CLI of an agent" hidden></section>
${HUB_USAGE_POP_HTML}`

export const HUB_STATUS_CSS = `
.hs { position: fixed; z-index: 9; bottom: 0; left: 0; right: 0; height: 30px; display: flex; align-items: center; gap: 18px; padding: 0 18px; border-top: 1px solid var(--ax-border); background: var(--ax-bg); color: var(--ax-muted); font-size: 11.5px; white-space: nowrap; overflow-x: hidden; font-variant-numeric: tabular-nums; }
.hs__i, .hs__conn, .hs__btn { display: inline-flex; align-items: center; gap: 5px; }
.hs svg { width: 14px; height: 14px; flex: none; }
.hs__gap { margin-left: auto; }
/* Healthy says nothing (P1): the chip shows only while it connects, reconnects or is offline, and only a problem gets the dot. */
.hs__conn[data-state="ok"] { display: none; }
.hs__dot { display: none; width: 7px; height: 7px; border-radius: 50%; background: var(--ax-amber); }
.hs__conn[data-state="err"] .hs__dot, .hs__conn[data-state="off"] .hs__dot { display: block; }
.hs__conn[data-state="err"], .hs__conn[data-state="off"] { color: var(--ax-amber-ink); }
.hs__btn { font: inherit; color: var(--ax-text-2); background: none; border: 1px solid transparent; border-radius: var(--ax-radius-sm); padding: 2px 6px; cursor: pointer; }
.hs__btn[aria-expanded="true"] { background: var(--ax-surface-3); color: var(--ax-text); }
@media (hover: hover) { .hs__btn:hover { background: var(--ax-surface-3); color: var(--ax-text); } }
.hs__chev { width: 11px; height: 11px; }
/* One popover recipe for the bar (C7, C13): token shadow, opens from its trigger at scale(.98) over 150ms. */
@keyframes hs-pop { from { opacity: 0; transform: scale(.98); } }
.hsa:not([hidden]), .hsu-pop:not([hidden]) { animation: hs-pop 150ms cubic-bezier(.16, 1, .3, 1); }
@media (prefers-reduced-motion: reduce) { .hsa:not([hidden]), .hsu-pop:not([hidden]) { animation: none; } }
.hsa { position: fixed; z-index: 10; bottom: 36px; right: 18px; width: min(520px, calc(100vw - 36px)); max-height: 70vh; overflow: auto; padding: 12px 14px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius); background: var(--ax-bg); box-shadow: var(--ax-shadow-lg); font-size: var(--ax-fs-sm); transform-origin: bottom right; }
/* The React shell (z 30, ShellPage.tsx) ends above the bar; the bar's
   drop-downs open over the shell, under its Sheets (z 50) (#2101 R5). */
body:has([data-shell="simple"]) .hsa, body:has([data-shell="simple"]) .hsu-pop,
body:has([data-slot="settings"]) .hsa, body:has([data-slot="settings"]) .hsu-pop { z-index: 40; }
.hsa__lead, .hsa__note { margin: 0 0 8px; color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.hsa__note.is-ok { color: var(--ax-green-d); }
.hsa__note.is-err { color: var(--ax-red-ink); }
.hsa__note.is-wait { color: var(--ax-amber-ink); }
.hsa__p { border: 0; border-top: 1px solid var(--ax-border); margin: 8px 0 0; padding: 8px 0 4px; }
.hsa__p legend { font-weight: 600; padding: 0; }
.hsc__who { display: flex; align-items: center; gap: 8px; }
.hsc__who select { flex: 1; min-width: 0; font: inherit; padding: 4px 8px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-md); background: var(--ax-surface); color: var(--ax-text); }
.hsc__eng { display: flex; align-items: center; gap: 8px; padding: 3px 0; }
.hsc__eng .ax-eng, .hs__eng .ax-eng { width: 15px; height: 15px; }
.hs__eng { display: inline-flex; }
.hsc__acts { margin: 8px 0; }
/* The status bar takes 30 px: the columns stop above it, so no page scrolls past the window (C23, #2352). */
@media (min-width: 641px) { body { padding-bottom: 30px; } .ax-wall, .ax-wall__main { min-height: calc(100vh - 30px); } .ax-wall__nav, .hc { height: calc(100vh - 30px); } }
@media (min-width: 1181px) { .wcx { height: calc(100vh - 30px); } }
.hs__acct { font: inherit; color: var(--ax-text-2); background: none; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-md); padding: 1px 8px; cursor: pointer; }
/* Accounts is its one word at every width; who is in use is in its tooltip and drop-down (#3690). */
.hs__acct-s { display: none; }
.hs__acct[aria-expanded="true"] { border-color: var(--ax-accent); color: var(--ax-text); }
/* Account rows (#2113 D3, D4): the account in use is marked; a click on another row switches. */
.hsa__h { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.hsa__new { display: inline-flex; align-items: center; gap: 4px; font-size: var(--ax-fs-xs); padding: 2px 8px; }
.hsa__new svg, .hsa__mark svg, .hsa-dlg__wait svg, .ax-dialog__f .ax-btn svg { width: 14px; height: 14px; flex: none; }
.hsa__row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; border-radius: var(--ax-radius-md); }
.hsa__pick { display: grid; grid-template-columns: 16px minmax(0, 1fr); gap: 8px; align-items: center; min-width: 0; padding: 5px 6px; font: inherit; font-size: 13px; text-align: left; color: var(--ax-text); background: none; border: 0; border-radius: var(--ax-radius-md); cursor: pointer; }
.hsa__row[data-active] .hsa__pick { cursor: default; }
@media (hover: hover) { .hsa__row:not([data-active]) .hsa__pick:hover { background: var(--ax-surface-3); } }
.hsa__pick:focus-visible { outline: 2px solid var(--ax-accent); outline-offset: 1px; }
.hsa__mark { display: inline-flex; color: var(--ax-text); }
.hsa__who { display: flex; flex-direction: column; min-width: 0; }
.hsa__email { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hsa__row[data-active] .hsa__email { font-weight: 600; }
.hsa__sub { color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.hsa__row code { font-family: var(--ax-mono); font-size: var(--ax-fs-xs); overflow-wrap: anywhere; }
/* Remove is rare: shown on row hover or focus, always on touch (orca-design P3). */
@media (hover: hover) { .hsa__rm--quiet { opacity: 0; } .hsa__row:hover .hsa__rm--quiet, .hsa__row:focus-within .hsa__rm--quiet { opacity: 1; } }
.hsa__det { margin: 4px 0 2px; font-size: var(--ax-fs-xs); color: var(--ax-muted); }
.hsa__det summary { cursor: pointer; width: max-content; }
.hsa__det dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 2px 10px; margin: 4px 0 0; }
.hsa__det dt { color: var(--ax-text-2); }
.hsa__det dd { margin: 0; }
.hsa__det code { font-family: var(--ax-mono); overflow-wrap: anywhere; }
/* The sign-in pop-up (#2113 D1): the daemon UI's ax-dialog, one primary action. */
.hsa-dlg .ax-dialog__d { margin-bottom: 10px; }
.hsa-dlg .is-err { color: var(--ax-red-ink); }
.hsa-dlg .is-ok { color: var(--ax-green-d); }
.hsa-dlg__wait { display: flex; align-items: center; gap: 6px; }
.hsa-dlg__wait svg { animation: hsa-spin 1s linear infinite; }
@keyframes hsa-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .hsa-dlg__wait svg { animation: none; } }
.hsa-dlg__cmd { margin: 0 0 10px; padding: 8px 10px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-md); background: var(--ax-surface); font-family: var(--ax-mono); font-size: var(--ax-fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
.hsa-dlg__code { margin: 0 0 10px; }
.hsa-dlg .ax-dialog__f .ax-btn { display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
.hsa__miss { color: var(--ax-amber-ink); font-style: normal; }
.hsa__in { color: var(--ax-muted); font-size: var(--ax-fs-xs); }
.hsa__acts { display: inline-flex; gap: 8px; }
.hsa__login { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 0 0 6px 24px; }
.hsa__login .hsa__note { margin: 0; }
.hsa__code { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; flex: 1 1 100%; }
.hsa__code input { font: inherit; font-family: var(--ax-mono); padding: 4px 8px; border: 1px solid var(--ax-border); border-radius: var(--ax-radius-md); background: var(--ax-surface); color: var(--ax-text); }
.hsa__auto { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 8px; align-items: start; padding: 6px 0 2px; font-size: var(--ax-fs-sm); }
.hsa__rm { font: inherit; font-size: var(--ax-fs-xs); background: none; border: 0; color: var(--ax-muted); cursor: pointer; text-decoration: underline; }
/* Up to 1180 px (the icon nav), everything still fits on one line down to
   900 px: the CLI button shortens with an ellipsis (the CLI drop-down names
   the agent), Accounts is its one word (the full words stay in its title),
   Theme is its icon and the engines keep their logo and bars
   (hub-status-usage.ts) (#2101 "fits 900 px"). */
.hs > * { flex: none; }
.hs [hidden] { display: none !important; }
/* The CLI button is the one item that gives way, so the version at the right end is never cut (#3690). */
#hs-cli { flex: 0 1 auto; min-width: 0; }
#hs-cli-t { overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
@media (max-width: 1180px) {
  .hs { gap: 12px; padding: 0 10px; overflow-x: hidden; }
  .hs__btn[data-wall-theme] > span { display: none; }
  #hs-cli-t { max-width: 120px; }
}
@media (max-width: 640px) { .hs, .hsa { display: none; } }
/* Each thing once (R27): on a computer the version is the bar's; the title
   row keeps only "Restart pending" and "as of". A phone has no bar, so its
   title row keeps the version. */
@media (min-width: 641px) { .wbl .wbl__v { display: none; } }
`
