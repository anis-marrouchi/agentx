// --- The Wiki in the simple shell (#2457) ---
//
// `#page=home&pane=wiki&open=<wiki path>`: the wiki (/admin/wiki/, its own
// server-rendered app) in the shell's centre, in a same-origin frame, with
// the Hub's look put on each page it loads (../wiki.ts wikiHubCss) and the
// Hub's theme, followed live. The page in view goes into the shell's
// address. The header keeps the Hub's bar: the page's title, Home, Reload
// and Open on its own. Before, the menu's Wiki left the Hub for the wiki.
import { useEffect, useRef, useState, type ReactNode } from "react"
import { wikiHref, wikiHubCss, wikiPath, wikiPathOf, wikiSrc, wikiTitle } from "../wiki"
import { Button, EmptyState, Icon, cn } from "../ui"

const STYLE_ID = "ax-hub-wiki-look"

/** Put the Hub's look and theme on the frame's page. False when the frame
 *  cannot be read (another origin, or not loaded). */
export function dressWiki(frame: HTMLIFrameElement | null): boolean {
  let doc: Document | null = null
  try { doc = frame?.contentDocument ?? null } catch { return false }
  if (!doc?.documentElement) return false
  const hub = getComputedStyle(document.documentElement)
  let style = doc.getElementById(STYLE_ID)
  if (!style) {
    style = doc.createElement("style")
    style.id = STYLE_ID
    ;(doc.head ?? doc.documentElement).appendChild(style)
  }
  style.textContent = wikiHubCss((t) => hub.getPropertyValue(t))
  if (document.documentElement.getAttribute("data-theme") === "dark") doc.documentElement.setAttribute("data-theme", "dark")
  else doc.documentElement.removeAttribute("data-theme")
  return true
}

export function WikiPane({ open, phoneBar }: { open: string | null; phoneBar?: ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null)
  // The frame's first address only: later pages are the frame's own moves,
  // and setting src again would reload it.
  const [src] = useState(() => wikiSrc(wikiPath(open)))
  const [title, setTitle] = useState("Wiki")
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)

  // A link to another wiki page (the menu, a search hit, Back) moves the frame.
  useEffect(() => {
    const f = frame.current
    const want = wikiPath(open)
    let now: string | null = null
    try { now = f?.contentWindow ? wikiPathOf(f.contentWindow.location) : null } catch { /* not readable */ }
    if (f?.contentWindow && now !== null && now !== want) f.contentWindow.location.replace(wikiSrc(want))
  }, [open])

  // The Hub's theme switch re-dresses the page in view.
  useEffect(() => {
    const mo = new MutationObserver(() => dressWiki(frame.current))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] })
    return () => mo.disconnect()
  }, [])

  const onLoad = () => {
    setLoading(false)
    const f = frame.current
    let path: string | null = null
    let name = ""
    try {
      path = f?.contentWindow ? wikiPathOf(f.contentWindow.location) : null
      name = wikiTitle(f?.contentDocument?.title || "")
    } catch { /* another origin */ }
    if (path === null || !dressWiki(f)) { setFailed(true); return }
    setFailed(false)
    setTitle(name)
    const href = wikiHref(path)
    if (location.hash !== href) history.replaceState(history.state, "", href)
  }

  const reload = () => { setLoading(true); try { frame.current?.contentWindow?.location.reload() } catch { /* not readable */ } }
  const home = () => { setLoading(true); try { frame.current?.contentWindow?.location.replace(wikiSrc("/")) } catch { /* not readable */ } }
  const ownTab = () => {
    let p = wikiPath(open)
    try { p = (frame.current?.contentWindow && wikiPathOf(frame.current.contentWindow.location)) || p } catch { /* keep the address */ }
    return wikiSrc(p)
  }

  return (
    <section aria-label="Wiki" data-shell="wiki" className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {phoneBar}
        <Icon name="book-open" className="size-4 shrink-0 text-muted-foreground" />
        <h1 className="min-w-0 truncate text-sm font-medium" data-shell="wiki-title">{title}</h1>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" aria-label="Wiki home" title="Wiki home" onClick={home}>
            <Icon name="house" className="size-4" />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" aria-label="Reload" title="Reload" onClick={reload}>
            <Icon name="refresh-cw" className={cn("size-4", loading && "animate-spin")} />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" asChild>
            <a href={src} aria-label="Open on its own" title="Open on its own" target="_blank" rel="noopener" onClick={(e) => { e.currentTarget.href = ownTab() }}>
              <Icon name="external-link" className="size-4" />
            </a>
          </Button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        {failed ? (
          <div className="absolute inset-0 z-10 bg-background p-4">
            <EmptyState icon="book-open" title="Could not show the wiki here" action={<Button size="sm" variant="outline" asChild><a href={WIKI_HOME} target="_blank" rel="noopener">Open on its own</a></Button>}>
              The page left the wiki, or the dashboard did not answer.
            </EmptyState>
          </div>
        ) : null}
        <iframe ref={frame} src={src} title="Wiki" onLoad={onLoad} data-shell="wiki-frame" className={cn("size-full border-0 bg-background transition-opacity duration-150", loading && "opacity-60")} />
      </div>
    </section>
  )
}

const WIKI_HOME = wikiSrc("/")
