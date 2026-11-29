// --- The shell's panels and Back / Forward (#2101 P, restored) ---
//
// #2339 (fb0d8c13) let the old Hub's side menu and right panel be resized,
// collapsed and expanded, remembered, and put Back and Forward in its
// titlebar (src/daemon/ui/pages/hub-panels.ts). The React shell
// (ShellPage.tsx) covers that frame, so it lost them. This file brings them
// back on the shell with the old Hub's own helpers and its saved state (the
// one key, ax.hub.panels, which the status bar's Reset layout clears):
//   - side menu: drag its edge (200-420 px), double-click the edge for its
//     default width, ← → move it 16 px, Enter folds it to the icon rail.
//     The fold itself is the shell's own (⌘B, menu.ts readMenuRail).
//   - right column: drag its edge (280 px to 70% of the window),
//     double-click for 300 px, ← →, Enter or Esc folds it; ⌘J on a Mac and
//     the Files button in the bar fold it and show it again.
//   - the page in the middle keeps 480 px (hubPanelsFit); the saved widths
//     stay as saved, so a wider window gives them back.
//   - Back and Forward walk the tab's history, from the start of each
//     pane's bar, over 640 px.
// Over 1180 px only for the panels: the rail and the Sheets below it are
// unchanged. Pure functions here (test/hub-shell-panels.test.ts); the
// hooks and the edge are in PanelGrip.tsx.
import {
  HUB_PANELS_KEY, HUB_PANEL_LIMITS, hubPanelClamp, hubPanelsFit, hubPanelsRead,
  type HubPanelId, type HubPanelLimits, type HubPanels,
} from "../../daemon/ui/pages/hub-panels"

export { HUB_PANELS_KEY, HUB_PANEL_STEP, type HubPanelId, type HubPanels } from "../../daemon/ui/pages/hub-panels"

/** The old Hub's bounds, with the shell's right column: 300 px when nothing
 *  is saved (as it was drawn before), down to 280 px. */
export const SHELL_PANEL_LIMITS: HubPanelLimits = { ...HUB_PANEL_LIMITS, cxMin: 280, cxDefaultMin: 300, cxDefaultShare: 0 }

type Store = Pick<Storage, "getItem" | "setItem">
const browserStore = (): Store | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage } catch { return null }
}

export function readShellPanels(viewport: number, store: Store | null = browserStore()): HubPanels {
  let raw: string | null = null
  try { raw = store?.getItem(HUB_PANELS_KEY) ?? null } catch { raw = null }
  return hubPanelsRead(raw, viewport, SHELL_PANEL_LIMITS)
}

export function saveShellPanels(p: HubPanels, store: Store | null = browserStore()): void {
  try { store?.setItem(HUB_PANELS_KEY, JSON.stringify(p)) } catch { /* private mode: this page only */ }
}

/** The widths the columns take now, in px. `rail`: the menu is the icon
 *  rail; `right`: the chat in view has a right column (folded or not).
 *  `cx` is 0 while the right column does not show. */
export function shellWidths(p: HubPanels, o: { rail: boolean; right: boolean; viewport: number }): { nav: number; cx: number } {
  const lim = SHELL_PANEL_LIMITS
  const fit = hubPanelsFit({ nav: { w: p.nav.w, folded: o.rail }, cx: p.cx }, o.viewport, o.right, lim)
  const nav = o.rail ? lim.navRail : fit.nav.w ?? lim.navDefault
  const cx = o.right && !p.cx.folded ? fit.cx.w ?? lim.cxDefaultMin : 0
  return { nav, cx }
}

/** A width for one panel, kept in its bounds and leaving the page 480 px
 *  next to `others` (the other column's width now). */
export function shellPanelWidth(id: HubPanelId, w: number, viewport: number, others: number): number {
  return hubPanelClamp(id, w, viewport, others, SHELL_PANEL_LIMITS) ?? (id === "nav" ? SHELL_PANEL_LIMITS.navDefault : SHELL_PANEL_LIMITS.cxDefaultMin)
}

/** The narrowest and widest a panel can go in this window. */
export function shellPanelRange(id: HubPanelId, viewport: number, others: number): { min: number; max: number } {
  const min = id === "nav" ? SHELL_PANEL_LIMITS.navMin : SHELL_PANEL_LIMITS.cxMin
  return { min, max: shellPanelWidth(id, 1e6, viewport, others) }
}

/** Where the old Hub's page script (HUB_PANELS_SCRIPT, which runs under
 *  the shell) keeps the furthest history entry ahead, without the
 *  Navigation API; each entry carries its own index in history.state.axIdx. */
export const HUB_HIST_TOP_KEY = "ax.hub.histTop"

/** Whether Back and Forward have somewhere to go in this tab: the
 *  Navigation API's answer when the browser has it, else the entry's index
 *  against the furthest one ahead. */
export function histCan(
  nav: { canGoBack?: unknown; canGoForward?: unknown } | null | undefined, state: unknown, top: number,
): { back: boolean; fwd: boolean } {
  if (nav && typeof nav.canGoBack === "boolean") return { back: nav.canGoBack, fwd: nav.canGoForward === true }
  const i = state && typeof state === "object" ? (state as { axIdx?: unknown }).axIdx : undefined
  const idx = typeof i === "number" && isFinite(i) && i >= 0 ? i : 0
  return { back: idx > 0, fwd: idx < top }
}
