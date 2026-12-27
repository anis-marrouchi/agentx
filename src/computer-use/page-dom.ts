// --- Page changes in the agent Chrome while the agent animates (#3027) ---
//
// The drawn cursor and marks are an overlay: nothing on the page moves.
// The owner (2026-12-02): while an agent animates, it must be able to change
// the page itself, client side only, e.g. lift and carry a real element.
// No clicks, submits, requests or saved changes; a reload restores it all.
//
// So: a CDP client for the agent Chrome (scripts/agent-chrome.sh, port
// AGENTX_CHROME_PORT, default 9222) and one FIXED page script. The model
// never sends code: it sends words (target, to), a label and seconds,
// passed in as JSON. The script only adds marks and inline styles, keeps
// what it changed, and undoes it all on restore or after `seconds`.

import type { Rect } from "@/voice/presence"

export const PAGE_VERBS = ["annotate", "carry", "restore"] as const
export type PageVerb = (typeof PAGE_VERBS)[number]

export const PAGE_SECONDS = 60
export const MAX_PAGE_SECONDS = 600
export const CARRY_MS = 900

export interface PageArgs {
  verb: PageVerb
  /** annotate, carry: the words on the element. */
  target?: string
  /** carry: the words on where it goes. */
  to?: string
  /** carry: where it goes, in screen points (a look's rect). */
  toRect?: Rect
  /** annotate: the label beside the outline. */
  label?: string
  /** Until it is undone by itself. */
  seconds?: number
  color?: string
  ms?: number
  /** carry: ms before it starts moving, while the cursor glides onto it. */
  lead?: number
}

/** What the page script answers. Rects are screen points. */
export interface PageResult {
  ok: boolean
  error?: string
  label?: string
  from?: Rect
  to?: Rect
  undone?: number
}

export interface PageTab { id: string; url: string; title: string; ws: string }

export interface PageDeps {
  /** The agent Chrome's front tab; null when it is not running. */
  front(): Promise<PageTab | null>
  /** Runs the fixed page script with these args in that tab. */
  run(tab: PageTab, args: PageArgs): Promise<PageResult>
}

/** The checked args for the page script, or why not. */
export function pageArgs(body: Record<string, unknown>): PageArgs | { error: string } {
  const verb = String(body.do ?? "") as PageVerb
  if (!PAGE_VERBS.includes(verb)) return { error: `page: do is one of ${PAGE_VERBS.join(", ")}` }
  if (verb === "restore") return { verb }
  const target = typeof body.target === "string" ? body.target.trim().slice(0, 300) : ""
  if (!target) return { error: `page ${verb}: target, the words on the element` }
  const raw = body.seconds
  const seconds = typeof raw === "number" && Number.isFinite(raw) ? raw : PAGE_SECONDS
  if (seconds < 1 || seconds > MAX_PAGE_SECONDS) return { error: `page: seconds is 1 to ${MAX_PAGE_SECONDS}; everything is undone after it` }
  const color = typeof body.color === "string" && /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : "#1A56C4"
  if (verb === "annotate") {
    const label = typeof body.text === "string" ? body.text.trim().slice(0, 120) : ""
    return { verb, target, seconds, color, ...(label ? { label } : {}) }
  }
  const to = typeof body.to === "string" ? body.to.trim().slice(0, 300) : ""
  const r = body.toRect as Record<string, unknown> | undefined
  const toRect = r && typeof r.x === "number" && typeof r.y === "number"
    ? { x: r.x, y: r.y, width: typeof r.width === "number" ? r.width : 0, height: typeof r.height === "number" ? r.height : 0 }
    : undefined
  if (!to && !toRect) return { error: "page carry: to (the words on where it goes) or toRect" }
  return { verb, target, seconds, color, ms: CARRY_MS, ...(to ? { to } : {}), ...(toRect ? { toRect } : {}) }
}

/**
 * The one script run in the page. It only reads the DOM, adds marks
 * (`data-agentx-mark`) and inline styles, and keeps every element whose
 * style it changed with the style it had. No clicks, form or network
 * calls, no storage: test/computer-page.test.ts checks that.
 */
export const PAGE_SCRIPT = `(function (a) {
  var KEY = "__agentxPage";
  var st = window[KEY] || (window[KEY] = { els: [], marks: [], timer: 0 });
  function undo() {
    var n = st.marks.length + st.els.length;
    st.marks.forEach(function (m) { m.remove(); });
    st.els.forEach(function (e) {
      if (e.was === null) e.el.removeAttribute("style"); else e.el.setAttribute("style", e.was);
    });
    st.marks = []; st.els = []; clearTimeout(st.timer); st.timer = 0;
    return n;
  }
  if (a.verb === "restore") return { ok: true, undone: undo() };
  var top = window.outerHeight - window.innerHeight;
  function screen(r) {
    return { x: Math.round(window.screenX + r.left), y: Math.round(window.screenY + top + r.top),
      width: Math.round(r.width), height: Math.round(r.height) };
  }
  function seen(r) { return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth; }
  function find(words) {
    var w = words.toLowerCase(), best = null, size = Infinity, inView = false;
    var all = document.body.querySelectorAll("*");
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.closest("[data-agentx-mark]") || /^(SCRIPT|STYLE|NOSCRIPT|HTML|BODY)$/.test(el.tagName)) continue;
      var t = (el.innerText || el.getAttribute("aria-label") || "").trim().toLowerCase();
      if (t.indexOf(w) < 0) continue;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      var v = seen(r), s = r.width * r.height;
      if ((v && !inView) || (v === inView && s < size)) { best = el; size = s; inView = v; }
    }
    if (best && !inView) best.scrollIntoView({ block: "center" });
    return best;
  }
  function keep(el) {
    for (var i = 0; i < st.els.length; i++) if (st.els[i].el === el) return;
    st.els.push({ el: el, was: el.getAttribute("style") });
  }
  function later() { clearTimeout(st.timer); st.timer = setTimeout(undo, a.seconds * 1000); }
  var el = find(a.target);
  if (!el) return { ok: false, error: "Nothing on the page reads \\"" + a.target + "\\"." };
  var r = el.getBoundingClientRect();
  var label = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 80);
  if (a.verb === "annotate") {
    var m = document.createElement("div");
    m.setAttribute("data-agentx-mark", "");
    m.style.cssText = "position:absolute;pointer-events:none;z-index:2147483647;border:3px solid " + a.color +
      ";border-radius:6px;box-sizing:border-box;left:" + (r.left + window.scrollX - 4) + "px;top:" + (r.top + window.scrollY - 4) +
      "px;width:" + (r.width + 8) + "px;height:" + (r.height + 8) + "px";
    if (a.label) {
      var tag = document.createElement("div");
      tag.textContent = a.label;
      tag.style.cssText = "position:absolute;left:-3px;bottom:100%;margin-bottom:4px;padding:2px 8px;border-radius:4px;white-space:nowrap;" +
        "font:600 12px/1.5 system-ui,sans-serif;color:#fff;background:" + a.color;
      m.appendChild(tag);
    }
    document.documentElement.appendChild(m);
    st.marks.push(m);
    later();
    return { ok: true, label: label, from: screen(r) };
  }
  var dest;
  if (a.to) {
    var d = find(a.to);
    if (!d) return { ok: false, error: "Nothing on the page reads \\"" + a.to + "\\"." };
    dest = d.getBoundingClientRect();
    r = el.getBoundingClientRect();
  } else {
    var x = a.toRect.x - window.screenX, y = a.toRect.y - window.screenY - top;
    dest = { left: x, top: y, width: a.toRect.width, height: a.toRect.height };
  }
  var dx = dest.left + dest.width / 2 - (r.left + r.width / 2);
  var dy = dest.top + dest.height / 2 - (r.top + r.height / 2);
  keep(el);
  if (getComputedStyle(el).position === "static") el.style.position = "relative";
  el.style.zIndex = "2147483646";
  el.style.pointerEvents = "none";
  el.style.boxShadow = "0 12px 32px rgba(0,0,0,.25)";
  el.style.transition = "transform " + a.ms + "ms ease-in-out";
  var move = "translate(" + Math.round(dx) + "px," + Math.round(dy) + "px) scale(1.04)";
  if (a.lead) setTimeout(function () { if (st.els.length) el.style.transform = move; }, a.lead);
  else el.style.transform = move;
  later();
  return { ok: true, label: label, from: screen(r),
    to: screen({ left: r.left + dx, top: r.top + dy, width: r.width, height: r.height }) };
})`

/** The expression for Runtime.evaluate: the fixed script, the args as JSON. */
export function pageExpression(args: PageArgs): string {
  return `${PAGE_SCRIPT}(${JSON.stringify(args)})`
}

// --- CDP ---

export const CDP_TIMEOUT_MS = 5000

export function chromePort(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.AGENTX_CHROME_PORT)
  return Number.isInteger(n) && n > 0 ? n : 9222
}

/** The front web page of the agent Chrome: Chrome lists the last used tab first. */
export async function cdpFront(port: number, fetchFn: typeof fetch = fetch): Promise<PageTab | null> {
  let list: Array<Record<string, unknown>>
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(CDP_TIMEOUT_MS) })
    if (!res.ok) return null
    list = await res.json() as Array<Record<string, unknown>>
  } catch {
    return null
  }
  const tab = list.find((t) => t.type === "page" && /^https?:/.test(String(t.url)) && typeof t.webSocketDebuggerUrl === "string")
  return tab ? { id: String(tab.id), url: String(tab.url), title: String(tab.title ?? ""), ws: String(tab.webSocketDebuggerUrl) } : null
}

/** Runs the page script in the tab over its CDP socket. */
export function cdpRun(tab: PageTab, args: PageArgs): Promise<PageResult> {
  return new Promise((resolve) => {
    let ws: WebSocket
    try { ws = new WebSocket(tab.ws) } catch (e) { resolve({ ok: false, error: `The agent Chrome did not answer: ${(e as Error).message}` }); return }
    const end = (r: PageResult) => { clearTimeout(timer); try { ws.close() } catch { /* already closed */ } resolve(r) }
    const timer = setTimeout(() => end({ ok: false, error: "The agent Chrome did not answer in time." }), CDP_TIMEOUT_MS)
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: pageExpression(args), returnByValue: true } }))
    ws.onerror = () => end({ ok: false, error: "The agent Chrome closed the connection." })
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data)) as { id?: number; result?: { result?: { value?: PageResult }; exceptionDetails?: { text?: string } } }
      if (msg.id !== 1) return
      const ex = msg.result?.exceptionDetails
      end(ex ? { ok: false, error: `The page script failed: ${ex.text ?? "error"}` } : msg.result?.result?.value ?? { ok: false, error: "No answer from the page." })
    }
  })
}

export function cdpPage(port = chromePort()): PageDeps {
  return { front: () => cdpFront(port), run: cdpRun }
}
