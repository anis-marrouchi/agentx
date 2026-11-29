// --- The AgentX window's page in the simulator (#2639) ---
//
// Loaded as /try/app/index.html inside the simulated desktop's AgentX
// window. It waits for the scene's "load" (the scenario's seed and the Hub
// page to open), puts the fake backend under fetch and EventSource, then
// starts the real Hub (src/hub/main.tsx, built by docs/.scripts/build-sim-app.mjs).
// After that it does what the scene asks: find a button, click it, type,
// change page, push a backend event. Messages: { sim: "op", id, op, args }
// in, { sim: "ok" | "err", id, result } out, and { sim: "ready" } once.
import { AX_TOKENS_CSS } from "../../../../../src/daemon/ui/tokens"
import { hubReactPageIds } from "../../../../../src/hub/pages"
import type { SimEvent, SimRect, SimSeed } from "../types"
import { SimBackend, SIM_NODE } from "./backend"
import { findTarget, typeInto, clickEl } from "./dom"
import { mountFrame } from "./frame"

declare global {
  interface Window { AX_HUB?: unknown; AX_HUB_HASH?: string; __sim?: SimBackend }
}

const base = new URL(".", location.href).pathname
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
let backend: SimBackend | null = null

// The Hub reads again every 5-15 s; on this page the backend changes when
// the scenario says, so reads come at most a second apart.
const realSetInterval = window.setInterval.bind(window)
window.setInterval = ((fn: TimerHandler, ms?: number, ...rest: unknown[]) =>
  realSetInterval(fn, ms && ms > 1000 ? 1000 : ms, ...rest)) as typeof window.setInterval

// --- fetch and EventSource go to the fake backend ---

const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href)
  if (!backend || url.origin !== location.origin || !/^\/(api|workflows)\//.test(url.pathname)) return realFetch(input, init)
  let body: unknown = undefined
  if (typeof init?.body === "string") { try { body = JSON.parse(init.body) } catch { body = init.body } }
  const method = (init?.method || "GET").toUpperCase()
  // Reads wait seed.loadMs the first time, so the real skeletons show (C3).
  await sleep(method === "GET" ? backend.delayFor(url) : 60)
  const r = backend.handle(method, url, body)
  return new Response(JSON.stringify(r.json), { status: r.status, headers: { "Content-Type": "application/json" } })
}

type Fn = (ev: { data: string }) => void
class SimEventSource {
  private fns = new Map<string, Fn[]>()
  private stopRun: (() => void) | null = null
  readyState = 0
  constructor(readonly url: string) {
    const u = new URL(url, location.href)
    setTimeout(() => this.open(u), 30)
  }
  addEventListener(type: string, fn: Fn) { this.fns.set(type, [...(this.fns.get(type) ?? []), fn]) }
  removeEventListener(type: string, fn: Fn) { this.fns.set(type, (this.fns.get(type) ?? []).filter((f) => f !== fn)) }
  close() { this.readyState = 2; this.stopRun?.() }
  private fire(type: string, data: unknown) {
    if (this.readyState === 2) return
    for (const f of this.fns.get(type) ?? []) f({ data: JSON.stringify(data) })
  }
  private open(u: URL) {
    this.readyState = 1
    // A run's answer, word by word (chat-stream.ts). The live snapshot
    // stream (live.ts) stays open and quiet.
    if (u.pathname === "/api/task/stream" && backend) {
      const l = backend.listen(u.searchParams.get("task") || "", {
        chunk: (text) => this.fire("chunk", { text, at: Date.now() }),
        end: () => this.fire("end", {}),
      })
      this.stopRun = l.stop
      this.fire("start", { initial: l.initial, done: l.done, message: l.message })
    }
  }
}
window.EventSource = SimEventSource as unknown as typeof EventSource

// --- The page ---

function addStyle(css: string) {
  const s = document.createElement("style")
  s.textContent = css
  document.head.appendChild(s)
}
// The tokens the daemon's /hub document carries, fonts served from here.
addStyle(AX_TOKENS_CSS.replace(/url\("\/assets\//g, `url("${base}`))
// No old-Hub status bar under the shell here: the shell takes the window.
addStyle(`html,body{margin:0;height:100%;background:var(--ax-bg)} [data-shell="simple"]{bottom:0!important}`)

function theme(dark: boolean) { document.documentElement.setAttribute("data-theme", dark ? "dark" : "light") }

/** Links to pages of the real daemon would leave the demo: they stay put. */
document.addEventListener("click", (e) => {
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
  if (!a) return
  const href = a.getAttribute("href") || ""
  if (href.startsWith("#")) return
  e.preventDefault()
  const hash = href.includes("#") ? href.slice(href.indexOf("#")) : ""
  if (hash) location.hash = hash
}, true)

async function drawn(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (document.querySelector('[data-shell="simple"] [data-shell="chat"], [data-shell="simple"] main > *')) break
    await sleep(40)
  }
  await sleep(250)
}

/** The Hub's QueryClient, found on React's root (main.tsx makes it and
 *  hands it to QueryClientProvider). Demo only: after a backend change the
 *  app reads again at once, as the daemon's pushes make it do for real.
 *  It walks React internals (__reactContainer$), so a React or main.tsx
 *  change can hide it: then it throws, and the example stops with this
 *  message instead of going on with a screen that never updates (#2639
 *  review C4). */
type Client = { invalidateQueries(): Promise<void> }
let client: Client | null = null
export const NO_QUERY_CLIENT =
  "the Hub's QueryClient was not found on #ax-hub-root (__reactContainer$): React or src/hub/main.tsx changed; update queryClient() in docs/.vitepress/theme/sim/app/sim.ts"
function queryClient(): Client {
  if (client) return client
  const root = document.getElementById("ax-hub-root") as (HTMLElement & Record<string, any>) | null
  const key = root && Object.keys(root).find((k) => k.startsWith("__reactContainer$"))
  let fiber = key ? root![key] : null
  for (let i = 0; fiber && i < 50; i++, fiber = fiber.child) {
    const c = fiber.memoizedProps?.client
    if (c && typeof c.invalidateQueries === "function") return (client = c)
  }
  throw new Error(NO_QUERY_CLIENT)
}

async function load(args: { hash: string; seed: SimSeed; dark: boolean }) {
  theme(args.dark)
  backend = new SimBackend(args.seed)
  backend.onChange(() => {
    try { void queryClient().invalidateQueries() } catch (err) { broken = err instanceof Error ? err : new Error(String(err)) }
  })
  window.__sim = backend
  window.AX_HUB = { pages: hubReactPageIds(true), owner: true, layout: { layout: "simple", show: {} } }
  window.AX_HUB_HASH = args.hash
  history.replaceState(null, "", args.hash)
  // The old frame's slot, so the feed and the Task page get the side menu (#2665).
  mountFrame()
  const entry = document.documentElement.dataset.hubEntry
  if (!entry) throw new Error("the Hub build is missing (run docs/.scripts/build-sim-app.mjs)")
  await import(/* @vite-ignore */ entry)
  await drawn()
  queryClient() // throws NO_QUERY_CLIENT now, before the first step, not later
}

/** Set when a backend change could not reach the app; the next op fails with it. */
let broken: Error | null = null

/** The target, waited for up to `ms`: a page that is still loading shows
 *  its skeleton first (seed.loadMs), and a menu or tab may still be opening.
 *  Without the wait a step could look before the screen is there, which is
 *  how an example stopped at random on its first click (#2639 N1). */
async function waitTarget(target: string, ms = 5000): Promise<HTMLElement | null> {
  for (const end = Date.now() + ms; ; await sleep(80)) {
    const el = findTarget(target)
    if (el || Date.now() > end) return el
  }
}

async function rectOf(target: string): Promise<SimRect | null> {
  const el = await waitTarget(target)
  if (!el) return null
  el.scrollIntoView({ block: "nearest" })
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

const ops: Record<string, (args: any) => unknown> = {
  load,
  go: async (a: { hash: string }) => { location.hash = a.hash; await sleep(400) },
  rect: (a: { target: string }) => rectOf(a.target),
  click: async (a: { target: string }) => {
    const el = await waitTarget(a.target)
    if (!el) throw new Error("not on screen: " + a.target)
    clickEl(el)
    await sleep(250)
  },
  type: async (a: { target: string; text: string; perCharMs?: number; after?: string }) => {
    const el = await waitTarget(a.target)
    if (!el) throw new Error("not on screen: " + a.target)
    await typeInto(el, a.text, a.perCharMs ?? 35, a.after)
  },
  push: async (a: { event: SimEvent }) => { await backend?.push(a.event, sleep) },
  theme: (a: { dark: boolean }) => theme(a.dark),
  misses: () => backend?.misses ?? [],
}

window.addEventListener("message", async (e: MessageEvent) => {
  if (e.source !== window.parent || !e.data || e.data.sim !== "op") return
  const { id, op, args } = e.data as { id: number; op: string; args: unknown }
  try {
    if (broken) throw broken
    const fn = ops[op]
    if (!fn) throw new Error("unknown op: " + op)
    const result = await fn(args)
    window.parent.postMessage({ sim: "ok", id, result: result ?? null }, "*")
  } catch (err) {
    console.error("[desktop sim app]", err)
    window.parent.postMessage({ sim: "err", id, result: err instanceof Error ? err.message : String(err) }, "*")
  }
})
window.parent.postMessage({ sim: "ready", node: SIM_NODE }, "*")
