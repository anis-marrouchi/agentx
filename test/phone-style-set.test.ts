// Hub review batch 25: one phone style set (S7) and the phone shell's
// icons and states (orca-design C9, C10, C15, C16, C25).
import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { renderAppLockedPage, renderAppPage, renderAppPairPage } from "../src/daemon/ui/pages/app"
import { renderMemberLockedPage, renderMemberSignInPage } from "../src/daemon/ui/pages/member"
import { PAIR_CSS, PHONE_BASE_CSS } from "../src/daemon/ui/pages/phone-base.css"

const PAGES = join(__dirname, "../src/daemon/ui/pages")

describe("one phone style set (S7)", () => {
  it("the phone app and the member pages share one base and one pairing form", () => {
    for (const html of [renderAppPage(), renderAppLockedPage(), renderAppPairPage(), renderMemberLockedPage(), renderMemberSignInPage(true)]) {
      expect(html).toContain(PHONE_BASE_CSS)
    }
    for (const html of [renderAppLockedPage(), renderAppPairPage(), renderMemberLockedPage(), renderMemberSignInPage(true)]) {
      expect(html).toContain(PAIR_CSS)
      expect(html.split(".pair-form {").length - 1).toBe(1)
    }
    for (const f of ["app-locked.client.ts", "member-styles.ts"]) {
      expect(readFileSync(join(PAGES, f), "utf8")).not.toContain("LOCKED_CSS")
    }
  })

  it("the pairing button uses the primary pair and the radius, and keeps the focus ring", () => {
    expect(PAIR_CSS).toContain(".pair-form button[type=submit] { color: var(--ax-primary-fg); background: var(--ax-primary); }")
    expect(PAIR_CSS).toMatch(/\.pair-form button \{[^}]*border-radius: var\(--ax-radius\);/)
    expect(PAIR_CSS).not.toMatch(/#fff|outline: none|--ax-radius-pill/)
  })

  it("the phone shell draws lucide icons, not glyphs or hand-drawn paths", () => {
    const html = renderAppPage()
    for (const name of ["bot", "message-square", "inbox", "bell", "ellipsis", "monitor", "activity", "chevron-left", "moon", "sun"]) {
      expect(html).toContain(`lucide-${name}`)
    }
    expect(html).not.toContain("‹ More")
    expect(html).not.toContain("content: '●'")
  })

  it("the offline strip and the sheet scrim use tokens, and a tab press stays small", () => {
    const css = readFileSync(join(PAGES, "app-redesign.css.ts"), "utf8")
    expect(css).not.toContain("#ffc94d")
    expect(css).not.toMatch(/::backdrop \{ background: rgb\(/)
    expect(css).toContain("::backdrop { background: var(--ax-overlay); }")
    expect(css).toContain("scale(.97)")
  })
})

describe("pair link (/app/pair)", () => {
  it("a failed pairing offers Try again, which re-sends the same key", () => {
    const html = renderAppPairPage()
    expect(html).toMatch(/<form id="retry" class="pair-form" hidden><button type="submit">Try again<\/button><\/form>/)
    expect(html).toContain("retry.hidden = false;")
    expect(html).toContain("'Bearer ' + key")
  })
})

describe("member and client pages (batch 28)", () => {
  it("state marks are the shared state icons, and the fold is a turning chevron", async () => {
    const { WORK_CSS } = await import("../src/daemon/ui/pages/member-styles")
    for (const tone of ["work", "wait", "stuck", "done", "free", "off"]) {
      expect(WORK_CSS).toMatch(new RegExp(`\\.state\\.${tone}::before \\{ -webkit-mask-image: url\\("data:image/svg\\+xml,`))
    }
    expect(WORK_CSS).not.toMatch(/clip-path: polygon|@keyframes halo|\\25BE|\\25B4/)
    expect(WORK_CSS).toContain(".agent .more[aria-expanded=\"true\"]::before { transform: rotate(90deg); }")
    expect(WORK_CSS).toContain("@keyframes ax-ic-spin")
  })

  it("Show this request, Notify and Check again are outline sm buttons; no 700 weights", async () => {
    const { BASE_CSS, WORK_CSS } = await import("../src/daemon/ui/pages/member-styles")
    const { renderMemberPage } = await import("../src/daemon/ui/pages/member")
    expect(renderMemberPage()).toContain('class="notify ax-btn ax-btn--sm"')
    expect(renderMemberPage()).toContain('class="more ax-btn ax-btn--sm"')
    expect(BASE_CSS + WORK_CSS).not.toMatch(/font-weight: 700/)
    expect(WORK_CSS).toMatch(/\.need ul \{[^}]*box-shadow: var\(--ax-shadow-xs\)/)
    expect(WORK_CSS).not.toMatch(/\.need \{[^}]*--ax-shadow-lg/)
  })

  it("the theme button is lucide SunMoon on the member and client pages", async () => {
    const { renderMemberPage } = await import("../src/daemon/ui/pages/member")
    const { renderClientPage } = await import("../src/daemon/ui/pages/client")
    for (const html of [renderMemberPage(), renderClientPage()]) {
      expect(html).toContain("lucide-sun-moon")
      expect(html).toContain('data-tip="Switch theme"')
      expect(html).not.toContain("◐")
    }
  })

  it("the waiting pages and the client's empty list offer Check again", async () => {
    const { renderMemberWaitingPage } = await import("../src/daemon/ui/pages/member")
    for (const html of [renderMemberWaitingPage(false), renderMemberWaitingPage(true), renderMemberWaitingPage(true, { elsewhere: false })]) {
      expect(html).toContain('<button type="button" id="again" class="ax-btn ax-btn--sm">Check again</button>')
      expect(html).toContain("again.addEventListener('click', check);")
    }
    const { renderClientPage } = await import("../src/daemon/ui/pages/client")
    expect(renderClientPage()).toContain('data-again>Check again</button>')
  })
})
