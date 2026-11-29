// The shell's panels and Back / Forward (#2101 P): restores #2339
// (fb0d8c13, src/daemon/ui/pages/hub-panels.ts), lost when the Hub moved to
// the React shell. Resize, collapse and expand, remembered, and Back and
// Forward in the bar.
import { readFileSync } from "fs"
import { join } from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { resolveHubLayout } from "../src/hub/layout"
import { HUB_PANELS_KEY, SHELL_PANEL_LIMITS, histCan, readShellPanels, saveShellPanels, shellPanelRange, shellPanelWidth, shellWidths, type HubPanels } from "../src/hub/shell/panels"
import { PanelGrip } from "../src/hub/shell/PanelGrip"
import { SimpleShell, type SimpleShellProps } from "../src/hub/pages/ShellPage"
import { TooltipProvider } from "../src/hub/ui"

function wrap(el: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
}
function memStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}
const P = (nav: number | null, cx: number | null, cxFolded = false): HubPanels => ({ nav: { w: nav, folded: false }, cx: { w: cx, folded: cxFolded } })
const simple = resolveHubLayout({ layout: "simple" })

describe("the widths the columns take", () => {
  it("nothing saved: the menu 280 px and the right column 300 px, as the shell drew them before", () => {
    expect(shellWidths(P(null, null), { rail: false, right: true, viewport: 1440 })).toEqual({ nav: 280, cx: 300 })
    expect(shellWidths(P(null, null), { rail: false, right: false, viewport: 1440 })).toEqual({ nav: 280, cx: 0 })
  })
  it("the icon rail is 56 px whatever width is saved", () => {
    expect(shellWidths(P(400, null), { rail: true, right: false, viewport: 1440 }).nav).toBe(56)
  })
  it("saved widths show; a folded right column takes no room", () => {
    expect(shellWidths(P(360, 500), { rail: false, right: true, viewport: 1600 })).toEqual({ nav: 360, cx: 500 })
    expect(shellWidths(P(360, 500, true), { rail: false, right: true, viewport: 1600 })).toEqual({ nav: 360, cx: 0 })
  })
  it("the page in the middle keeps 480 px in a narrow window", () => {
    const w = shellWidths(P(420, 800), { rail: false, right: true, viewport: 1280 })
    expect(1280 - w.nav - w.cx).toBeGreaterThanOrEqual(SHELL_PANEL_LIMITS.mainMin)
  })
})

describe("a drag or an arrow key", () => {
  it("the menu stays 200-420 px", () => {
    expect(shellPanelWidth("nav", 100, 1600, 300)).toBe(200)
    expect(shellPanelWidth("nav", 900, 1600, 300)).toBe(420)
  })
  it("the right column stays 280 px to 70% of the window, and leaves the page 480 px", () => {
    expect(shellPanelWidth("cx", 100, 1600, 280)).toBe(280)
    expect(shellPanelWidth("cx", 5000, 3000, 280)).toBe(2100)
    expect(shellPanelWidth("cx", 5000, 1600, 280)).toBe(1600 - 280 - 480)
    expect(shellPanelRange("cx", 1600, 280)).toEqual({ min: 280, max: 840 })
  })
})

describe("remembered in this browser", () => {
  it("one key, the old Hub's (ax.hub.panels), so Reset layout clears it", () => {
    const s = memStore()
    saveShellPanels(P(320, 420, true), s)
    expect([...s.m.keys()]).toEqual([HUB_PANELS_KEY])
    expect(readShellPanels(1600, s)).toEqual(P(320, 420, true))
  })
  it("nothing saved, or something broken, gives the defaults", () => {
    expect(readShellPanels(1600, memStore())).toEqual(P(null, null))
    const s = memStore(); s.setItem(HUB_PANELS_KEY, "{oops")
    expect(readShellPanels(1600, s)).toEqual(P(null, null))
  })
})

describe("Back and Forward", () => {
  it("the Navigation API's answer when the browser has it", () => {
    expect(histCan({ canGoBack: true, canGoForward: false }, null, 0)).toEqual({ back: true, fwd: false })
    expect(histCan({ canGoBack: false, canGoForward: true }, { axIdx: 3 }, 5)).toEqual({ back: false, fwd: true })
  })
  it("without it, the entry's index (the old page script's axIdx) against the furthest one ahead", () => {
    expect(histCan(undefined, null, 0)).toEqual({ back: false, fwd: false })
    expect(histCan(undefined, { axIdx: 2 }, 2)).toEqual({ back: true, fwd: false })
    expect(histCan(undefined, { axIdx: 1 }, 3)).toEqual({ back: true, fwd: true })
    expect(histCan(undefined, { axIdx: "x" }, 3)).toEqual({ back: false, fwd: true })
  })
})

describe("in the shell", () => {
  const draw = (p: Partial<SimpleShellProps> & { width?: "phone" | "rail" | "wide" }) =>
    wrap(createElement(SimpleShell, { view: simple, owner: true, agents: [{ id: "ada", name: "Ada" }], agent: "ada", ...p }))
  it("a computer: Back and Forward start the bar, off until there is somewhere to go", () => {
    const html = draw({ width: "wide" })
    expect(html).toMatch(/data-shell="history"[\s\S]*?aria-label="Back to the previous page"[^>]*disabled[\s\S]*?aria-label="Forward"[^>]*disabled/)
    expect(html).toContain("lucide-chevron-left")
    expect(html).toContain("lucide-chevron-right")
  })
  it("the icon rail has them too; a phone does not", () => {
    expect(draw({ width: "rail" })).toContain('data-shell="history"')
    expect(draw({ width: "phone" })).not.toContain('data-shell="history"')
  })
  it("the menu's edge is a separator you drag on a computer, not on the rail", () => {
    const html = draw({ width: "wide" })
    expect(html).toMatch(/role="separator" aria-orientation="vertical" aria-label="Resize the side menu"[^>]*aria-valuemin="200" aria-valuemax="420" aria-valuenow="280"[^>]*tabindex="0"/)
    expect(draw({ width: "rail" })).not.toContain('aria-label="Resize the side menu"')
  })
  it("the columns are as before until something is saved", () => {
    expect(draw({ width: "wide" })).toContain("grid-template-columns:280px minmax(0,1fr)")
    expect(draw({ width: "rail" })).toContain("grid-template-columns:56px minmax(0,1fr)")
  })
  it("the right column has its edge, folds with Esc, and Files in the bar folds it and shows it (⌘J)", () => {
    const src = readFileSync(join(__dirname, "../src/hub/pages/ShellPage.tsx"), "utf8")
    expect(src).toContain('<PanelGrip {...grip("cx")} />')
    expect(src).toMatch(/e\.key !== "Escape"[\s\S]*?foldCx\(true, true\)/)
    expect(src).toMatch(/\(right \? "Hide Files" : "Show Files"\) \+ " \(⌘J\)"/)
  })
})

describe("the edge", () => {
  it("names itself, says its width and range, and takes the focus", () => {
    const html = wrap(createElement(PanelGrip, { id: "cx", width: 333.4, min: 280, max: 840, onWidth: () => {}, onReset: () => {}, onFold: () => {} }))
    expect(html).toContain('aria-label="Resize the right column"')
    expect(html).toMatch(/aria-valuemin="280" aria-valuemax="840" aria-valuenow="333"/)
    expect(html).toContain('data-slot="panel-grip"')
    expect(html).toContain("cursor-col-resize")
    expect(html).toContain('title="Drag to resize. Double-click to reset."')
  })
})
