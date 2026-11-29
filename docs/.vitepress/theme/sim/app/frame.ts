// --- The old Hub frame, the small part the side menu needs (#2665) ---
//
// On a daemon the React Hub is drawn inside the old Hub's frame (wall.ts):
// the shell (#page=home) and the new Settings draw their own menu, and every
// other page (the feed, the Task page) gets the one side menu through
// HubMenuFrame.tsx, which draws into the old frame's slot #hub-react-menu
// inside #wall-nav and follows the frame's classes on .ax-wall. Without that
// slot the menu is not drawn at all, which is why the Hub page in the
// simulator had no side menu.
//
// This stand-in gives the menu its slot and does the three things the frame
// does for it: a column on the left on a computer; on a phone (640 px and
// less) a top bar whose "Open the menu" opens the menu as a sheet
// (.is-sheet), closed by its close button, the scrim, or a link in it.
// No old Hub code is copied: the classes and ids are the ones
// HubMenuFrame.tsx reads (MENU_SLOT, .is-sheet, [data-sheet-close]).
import { MENU_SLOT } from "../../../../../src/hub/shell/menu-frame"

const PHONE_MAX = 640

const CSS = `
body.sim-frame{display:grid;grid-template-columns:var(--sim-nav-w,272px) minmax(0,1fr);height:100%;overflow:hidden}
#wall-nav{min-height:0;height:100%;overflow:hidden;border-right:1px solid var(--ax-border);background:var(--ax-bg)}
.sim-main{min-width:0;min-height:0;height:100%;overflow:auto;display:flex;flex-direction:column}
.sim-main>#ax-hub-root{flex:1;min-height:0}
.sim-phonebar,.hub-scrim,#wall-nav [data-sheet-close]{display:none}
body.sim-frame:has(#${MENU_SLOT}:empty){grid-template-columns:minmax(0,1fr)}
body.sim-frame:has(#${MENU_SLOT}:empty) #wall-nav{display:none}
@media (max-width:${PHONE_MAX}px){
  body.sim-frame{grid-template-columns:minmax(0,1fr)}
  #wall-nav{display:none}
  body.sim-frame:not(:has(#${MENU_SLOT}:empty)) .sim-phonebar{display:flex}
  .sim-phonebar{align-items:center;gap:8px;flex:none;height:48px;padding:0 8px;border-bottom:1px solid var(--ax-border);background:var(--ax-bg);font:600 15px/1 var(--ax-font,inherit);color:var(--ax-fg)}
  .sim-phonebar button{display:inline-grid;place-items:center;width:40px;height:40px;border:0;border-radius:8px;background:transparent;color:inherit;cursor:pointer}
  .sim-phonebar svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round}
  .ax-wall.is-sheet #wall-nav{display:block;position:fixed;z-index:60;inset:0 auto 0 0;width:min(320px,85vw);box-shadow:var(--ax-shadow-lg,0 12px 32px rgb(0 0 0/.25));animation:sim-sheet-in 300ms cubic-bezier(.32,.72,0,1)}
  .ax-wall.is-sheet .hub-scrim{display:block;position:fixed;inset:0;z-index:59;border:0;padding:0;background:var(--ax-overlay,rgb(0 0 0/40%))}
}
@keyframes sim-sheet-in{from{transform:translateX(-100%)}to{transform:none}}
@media (prefers-reduced-motion:reduce){.ax-wall.is-sheet #wall-nav{animation:none}}
`

/** Builds the frame around #ax-hub-root. Call once, before the Hub starts. */
export function mountFrame(doc: Document = document): void {
  const body = doc.body
  const root = doc.getElementById("ax-hub-root")
  if (!root || doc.getElementById(MENU_SLOT)) return
  const style = doc.createElement("style")
  style.textContent = CSS
  doc.head.appendChild(style)
  body.classList.add("ax-wall", "sim-frame")

  const nav = doc.createElement("nav")
  nav.id = "wall-nav"
  nav.setAttribute("aria-label", "Side menu")
  const slot = doc.createElement("div")
  slot.id = MENU_SLOT
  slot.style.height = "100%"
  const close = doc.createElement("button")
  close.type = "button"
  close.setAttribute("data-sheet-close", "")
  close.setAttribute("aria-label", "Close the menu")
  nav.append(slot, close)

  const scrim = doc.createElement("button")
  scrim.type = "button"
  scrim.className = "hub-scrim"
  scrim.tabIndex = -1
  scrim.setAttribute("aria-hidden", "true")

  const main = doc.createElement("main")
  main.className = "sim-main"
  const bar = doc.createElement("div")
  bar.className = "sim-phonebar"
  bar.innerHTML =
    '<button type="button" class="hub-menu-btn" data-sheet-open aria-label="Open the menu" aria-controls="wall-nav">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button><span>AgentX</span>'
  root.replaceWith(main)
  main.append(bar, root)
  body.prepend(nav, scrim)

  const sheet = (on: boolean) => body.classList.toggle("is-sheet", on)
  doc.addEventListener("click", (e) => {
    const t = e.target as Element | null
    if (!t?.closest) return
    if (t.closest("[data-sheet-open]")) { sheet(true); return }
    if (t.closest("[data-sheet-close]") || t === scrim) { sheet(false); return }
    if (t.closest("#wall-nav a[href]")) sheet(false)
  })
  // A computer-wide window never has the sheet open.
  addEventListener("resize", () => { if (innerWidth > PHONE_MAX) sheet(false) })
}
