// --- The Wiki in the simple shell, as data (#2457) ---
//
// The wiki is its own server-rendered app at /admin/wiki/ (src/wiki/serve.ts
// createWikiHandler, mounted by board-dashboard.ts), with a warm paper look
// and its own theme switch. #2101 R8 asks for it "in the Hub look, or as a
// page of the Hub": pages/ShellWiki.tsx shows it in the shell's centre, in a
// frame from the same origin, and on each load gives it the Hub's look:
// the Hub's colour tokens and font in place of the wiki's, the Hub's theme,
// and no second logo or theme switch. The page in view is kept in the
// shell's address (`#page=home&pane=wiki&open=<wiki path>`), so Back, a
// reload and a shared link reopen it. Pure: no DOM, no React.

export const WIKI_BASE = "/admin/wiki"

/** A wiki path from the address: one under the wiki, else the wiki's home. */
export function wikiPath(open: string | null | undefined): string {
  const p = String(open || "")
  if (!p.startsWith("/") || p.startsWith("//") || /[\\\s]/.test(p) || p.split(/[?#]/)[0].split("/").includes("..")) return "/"
  return p
}

/** The frame's address for a wiki path. */
export function wikiSrc(path: string): string {
  return WIKI_BASE + wikiPath(path)
}

/** The wiki path of a page the frame shows, or null when it left the wiki. */
export function wikiPathOf(loc: { pathname: string; search?: string; hash?: string }): string | null {
  const p = loc.pathname
  if (p !== WIKI_BASE && !p.startsWith(WIKI_BASE + "/")) return null
  return wikiPath((p.slice(WIKI_BASE.length) || "/") + (loc.search || "") + (loc.hash || ""))
}

/** The page's name from its document title ("X — AgentX Wiki", "X — Wiki"). */
export function wikiTitle(docTitle: string): string {
  const t = docTitle.replace(/\s*—\s*(AgentX )?Wiki\s*$/, "").trim()
  return t && t !== "AgentX Wiki" ? t : "Wiki"
}

/** The shell's address for a wiki path: home is the bare pane. */
export function wikiHref(path: string): string {
  const p = wikiPath(path)
  return "#page=home&pane=wiki" + (p === "/" ? "" : "&open=" + encodeURIComponent(p))
}

/** The wiki's tokens and the Hub token each one takes: the classic pages
 *  (serve.ts CSS) and the typed view (ontology/view-layout.ts CSS). */
export const WIKI_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["--bg", "--ax-bg"],
  ["--bg-raised", "--ax-surface"],
  ["--bg-sunk", "--ax-surface-2"],
  ["--bg-hover", "--ax-surface-3"],
  ["--ink", "--ax-text"],
  ["--ink-2", "--ax-text-2"],
  ["--muted", "--ax-muted"],
  ["--muted-2", "--ax-muted"],
  ["--line", "--ax-border"],
  ["--line-2", "--ax-border-2"],
  ["--accent", "--ax-text"],
  ["--accent-hover", "--ax-text-2"],
  ["--accent-soft", "--ax-surface-3"],
  ["--cool", "--ax-text-2"],
  ["--cool-soft", "--ax-surface-2"],
  ["--ok", "--ax-ok"],
  ["--warn", "--ax-warn"],
  ["--err", "--ax-err"],
  ["--font-display", "--ax-font"],
  ["--font-ui", "--ax-font"],
  ["--font-mono", "--ax-mono"],
  ["--radius", "--ax-radius-md"],
  ["--radius-sm", "--ax-radius-sm"],
  ["--radius-lg", "--ax-radius"],
  // The typed view's own names.
  ["--paper", "--ax-bg"],
  ["--card", "--ax-surface"],
  ["--soft", "--ax-surface-2"],
  ["--edge", "--ax-border"],
  ["--subtle", "--ax-muted"],
  ["--accent-edge", "--ax-border-2"],
  ["--bad", "--ax-err"],
  ["--sans", "--ax-font"],
  ["--mono", "--ax-mono"],
]

/** The style the frame gets: the Hub's values for the wiki's tokens (read
 *  from the Hub page, so they follow its theme), the Hub's font, and the
 *  wiki's own logo and theme switch hidden (the shell has both). */
export function wikiHubCss(read: (hubToken: string) => string): string {
  const vars = WIKI_TOKENS.map(([w, h]) => [w, read(h).trim()] as const).filter(([, v]) => v)
  return [
    '@font-face { font-family: "Geist"; src: url("/assets/Geist-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }',
    '@font-face { font-family: "Geist Mono"; src: url("/assets/GeistMono-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }',
    ":root, :root[data-theme=\"dark\"] { " + vars.map(([k, v]) => k + ": " + v + ";").join(" ") + " --shadow-sm: none; --shadow-md: none; }",
    // The shell has the logo, the theme switch and the way back to the Hub.
    '.topbar-logo, #wiki-theme-toggle, .ox-logo, #ox-theme, body > a[href="/hub"] { display: none !important; }',
    "h1, h2, h3, .display { letter-spacing: -0.01em; }",
  ].join("\n")
}
