// --- Which pages get the one side menu (#2593) ---
//
// Plain data, in the main bundle: App.tsx decides here, and only then loads
// the frame itself (HubMenuFrame.tsx).
import type { HubBoot } from "../boot"
import { SHELL_PAGE } from "../shell"
import { SETTINGS_PAGE } from "../settings/old-sections"

/** The old menu's slot the frame draws into (wall.ts). */
export const MENU_SLOT = "hub-react-menu"

/** The old frame's state the side menu follows (hub-panels.ts classes). */
export type FrameState = "wide" | "rail" | "sheet"

/** Which of the frame's own buttons takes the focus. */
export type FrameFocus = "close" | "expand" | "collapse" | null

/**
 * Where the focus goes after the frame changes (#2593 review). React swaps
 * SideMenu and SideRail, so the button that had the focus is gone, and the
 * old frame's own fallbacks (its hidden close button, `.axp-navfold`) can't
 * take it.
 * - The Sheet opens: its close button, unless a rail Search opened it (the
 *   search box takes the cursor then).
 * - The Sheet closes back to the rail: the rail's Expand, when the focus was
 *   lost with the Sheet.
 * - A fold or expand the owner pressed in the menu, or ⌘B while the focus
 *   was in the menu and went with it: the button that undoes it.
 * A resize that changes the frame moves no focus.
 */
export function frameFocus(
  prev: FrameState, next: FrameState,
  o: { pressed: boolean; searching: boolean; lost: boolean; wasInMenu: boolean },
): FrameFocus {
  if (prev === next) return null
  if (next === "sheet") return o.searching ? null : "close"
  if (prev === "sheet") return next === "rail" && o.lost ? "expand" : null
  if (!o.pressed && !(o.lost && o.wasInMenu)) return null
  if (next === "rail") return "expand"
  return o.searching ? null : "collapse"
}

/** A rail Search's ask for the cursor ends when the menu folds or the Sheet closes. */
export function keepsSearch(prev: FrameState, next: FrameState): boolean {
  return !(prev !== next && (next === "rail" || prev === "sheet"))
}

/** Does this page get the frame: the simple layout, a viewer with the shell,
 *  and a page that has no menu of its own (the shell, the new Settings). */
export function wantsMenuFrame(page: string | null, boot: Pick<HubBoot, "pages" | "layout">): boolean {
  if (boot.layout.layout !== "simple" || !boot.pages.includes(SHELL_PAGE)) return false
  return page !== SHELL_PAGE && page !== SETTINGS_PAGE
}
