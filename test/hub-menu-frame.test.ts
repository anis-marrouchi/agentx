// #2593: in the simple layout the old Hub draws an empty slot for the React
// side menu (src/hub/shell/HubMenuFrame.tsx) and hides its own menu's rows
// from the first paint, so no page shows two menus or the old one.
import { describe, expect, it, vi } from "vitest"

// The React bundle is not built in the tests: stand in for its head tags.
vi.mock("../src/daemon/ui/hub-react", async (orig) => ({
  ...(await orig<typeof import("../src/daemon/ui/hub-react")>()),
  hubReactHead: () => '<script type="module" src="/hub-assets/main.js"></script>',
}))

const { renderWallPage } = await import("../src/daemon/ui/pages/wall")
const { resolveHubLayout } = await import("../src/hub/layout")
const { MENU_SLOT } = await import("../src/hub/shell/menu-frame")

const page = (layout: "simple" | "full", extra: { owner?: boolean; legacyPages?: string[] } = {}) =>
  renderWallPage({ owner: extra.owner ?? true, hub: { react: true, layout: resolveHubLayout({ layout }), legacyPages: extra.legacyPages } })

describe("the old Hub's slot for the one side menu (#2593)", () => {
  it("simple layout: the slot is the first thing in #wall-nav and the old rows step aside", () => {
    const html = page("simple")
    expect(html).toContain('<div class="ax-wall is-react-menu">')
    expect(html).toMatch(new RegExp(`<nav class="ax-wall__nav" id="wall-nav" aria-label="[^"]*">\\s*<div id="${MENU_SLOT}"></div>`))
  })
  it("full layout, a viewer without the shell, or the shell sent back: the old menu as before", () => {
    for (const html of [page("full"), page("simple", { owner: false }), page("simple", { legacyPages: ["home"] })]) {
      expect(html).not.toContain("is-react-menu")
      expect(html).not.toContain(MENU_SLOT)
    }
  })
})

describe("the side menu frame's focus after a change (#2593 review)", async () => {
  const { frameFocus, keepsSearch } = await import("../src/hub/shell/menu-frame")
  const o = (x: Partial<{ pressed: boolean; searching: boolean; lost: boolean; wasInMenu: boolean }> = {}) =>
    ({ pressed: false, searching: false, lost: false, wasInMenu: false, ...x })

  it("the Sheet opening puts the focus on its close button, unless a rail Search opened it", () => {
    expect(frameFocus("rail", "sheet", o())).toBe("close")
    expect(frameFocus("wide", "sheet", o())).toBe("close")
    expect(frameFocus("rail", "sheet", o({ searching: true }))).toBeNull()
  })
  it("the Sheet closing back to the rail gives the lost focus to Expand", () => {
    expect(frameFocus("sheet", "rail", o({ lost: true }))).toBe("expand")
    expect(frameFocus("sheet", "rail", o())).toBeNull()
    expect(frameFocus("sheet", "wide", o({ lost: true }))).toBeNull()
  })
  it("a fold or expand pressed in the menu focuses the button that undoes it", () => {
    expect(frameFocus("wide", "rail", o({ pressed: true }))).toBe("expand")
    expect(frameFocus("rail", "wide", o({ pressed: true }))).toBe("collapse")
    expect(frameFocus("rail", "wide", o({ pressed: true, searching: true }))).toBeNull()
  })
  it("⌘B with the focus in the menu counts; a resize moves no focus", () => {
    expect(frameFocus("wide", "rail", o({ lost: true, wasInMenu: true }))).toBe("expand")
    expect(frameFocus("wide", "rail", o({ lost: true }))).toBeNull()
    expect(frameFocus("rail", "wide", o())).toBeNull()
    expect(frameFocus("rail", "rail", o({ pressed: true }))).toBeNull()
  })
  it("a rail Search's cursor ask ends when the menu folds or the Sheet closes", () => {
    expect(keepsSearch("rail", "sheet")).toBe(true)
    expect(keepsSearch("rail", "wide")).toBe(true)
    expect(keepsSearch("wide", "rail")).toBe(false)
    expect(keepsSearch("sheet", "rail")).toBe(false)
    expect(keepsSearch("sheet", "wide")).toBe(false)
    expect(keepsSearch("wide", "wide")).toBe(true)
  })
})
