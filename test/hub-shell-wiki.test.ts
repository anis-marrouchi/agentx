// The Wiki in the React simple shell (#2457, #2101 R8): /admin/wiki/ in the
// shell's centre with the Hub's look, its data side (src/hub/wiki.ts) and
// the menu wiring.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { SHELL_MORE } from "../src/hub/shell"
import { shellPane } from "../src/hub/tasks"
import { WIKI_TOKENS, wikiHref, wikiHubCss, wikiPath, wikiPathOf, wikiSrc, wikiTitle } from "../src/hub/wiki"
import { WikiPane } from "../src/hub/pages/ShellWiki"

describe("the Wiki pane's data side", () => {
  it("keeps a wiki path, and sends anything else to the wiki's home", () => {
    expect(wikiPath("/article/decision/rules")).toBe("/article/decision/rules")
    expect(wikiPath("/search?q=deploy")).toBe("/search?q=deploy")
    for (const bad of [null, "", "article/x", "//evil.tld/x", "/../admin", "/a/../../x", "/a b", "/a\\b"]) expect(wikiPath(bad), String(bad)).toBe("/")
  })
  it("frames the wiki under its mount, and reads the frame's page back", () => {
    expect(wikiSrc("/article/x")).toBe("/admin/wiki/article/x")
    expect(wikiSrc("//evil.tld")).toBe("/admin/wiki/")
    expect(wikiPathOf({ pathname: "/admin/wiki/article/x", search: "?a=1", hash: "#h" })).toBe("/article/x?a=1#h")
    expect(wikiPathOf({ pathname: "/admin/wiki" })).toBe("/")
    expect(wikiPathOf({ pathname: "/admin/wikis/x" })).toBeNull()
    expect(wikiPathOf({ pathname: "/hub" })).toBeNull()
  })
  it("names the page from its title, either layout", () => {
    expect(wikiTitle("Release switch rule — AgentX Wiki")).toBe("Release switch rule")
    expect(wikiTitle("Wiki — Wiki")).toBe("Wiki")
    expect(wikiTitle("Assets — Wiki")).toBe("Assets")
    expect(wikiTitle("")).toBe("Wiki")
  })
  it("keeps the page in the shell's address, the home as the bare pane", () => {
    expect(wikiHref("/")).toBe("#page=home&pane=wiki")
    expect(wikiHref("/search?q=a%20b")).toBe("#page=home&pane=wiki&open=" + encodeURIComponent("/search?q=a%20b"))
    const p = shellPane(new URLSearchParams(wikiHref("/article/x").slice(1)))
    expect(p).toMatchObject({ pane: "wiki", open: "/article/x" })
  })
  it("gives every wiki token the Hub's value, and hides the wiki's own logo and theme switch", () => {
    const css = wikiHubCss((t) => (t === "--ax-text" ? " #111 " : t === "--ax-bg" ? "#fff" : ""))
    expect(css).toContain(":root, :root[data-theme=\"dark\"] { --bg: #fff; --ink: #111; --accent: #111;")
    expect(css).not.toContain("--muted:")
    expect(css).toContain('.topbar-logo, #wiki-theme-toggle, .ox-logo, #ox-theme, body > a[href="/hub"] { display: none !important; }')
    expect(css).toContain("--paper: #fff;")
    expect(css).toContain('font-family: "Geist"')
    expect(new Set(WIKI_TOKENS.map(([w]) => w)).size).toBe(WIKI_TOKENS.length)
  })
})

describe("the Wiki pane", () => {
  it("draws the Hub bar and a frame on the wiki page from the address", () => {
    const out = renderToStaticMarkup(createElement(WikiPane, { open: "/article/decision/rules" }))
    expect(out).toContain('data-shell="wiki"')
    expect(out).toContain('src="/admin/wiki/article/decision/rules"')
    expect(out).toContain('aria-label="Open on its own"')
    expect(out).toContain('aria-label="Wiki home"')
  })
  it("frames the home for an address outside the wiki", () => {
    expect(renderToStaticMarkup(createElement(WikiPane, { open: "https://evil.tld/" }))).toContain('src="/admin/wiki/"')
  })
})

describe("the Wiki menu wiring", () => {
  it("the menu item opens the pane in the shell, not the wiki on its own", () => {
    expect(SHELL_MORE.wiki?.href).toBe("#page=home&pane=wiki")
  })
})
