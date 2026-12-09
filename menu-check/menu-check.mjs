// Real-browser check for PR #3198 review: the Agents "…" menu on the row-patch path.
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { setTimeout as sleep } from "node:timers/promises"
const { closeChrome, pickChrome } = await import(process.argv[2] + "/scripts/headless-chrome.mjs")
const target = "http://127.0.0.1:18931", token = process.env.TOKEN, out = process.argv[3]
mkdirSync(out, { recursive: true })
const profile = mkdtempSync(join(tmpdir(), "ds-3198-chrome-"))
const chrome = spawn(pickChrome([]), ["--headless=new", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" })
let port, ws, id = 0; const pending = new Map(); const errors = []
const results = []
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? "  " + JSON.stringify(detail) : ""}`) }
try {
  const pf = join(profile, "DevToolsActivePort")
  for (let i = 0; !existsSync(pf) && i < 300; i++) await sleep(100)
  port = readFileSync(pf, "utf8").split("\n")[0]
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  ws = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener("open", r, { once: true }))
  const cdp = (method, params = {}) => new Promise((res, rej) => { const k = ++id; pending.set(k, { res, rej }); ws.send(JSON.stringify({ id: k, method, params })) })
  ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(String(data))
    if (m.id) { const p = pending.get(m.id); pending.delete(m.id); return m.error ? p.rej(new Error(m.error.message)) : p.res(m.result) }
    if (m.method === "Fetch.requestPaused") cdp("Fetch.continueRequest", { requestId: m.params.requestId, headers: Object.entries({ ...m.params.request.headers, Authorization: `Bearer ${token}` }).map(([name, value]) => ({ name, value })) }).catch(() => {})
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text)
  })
  const ev = async (e) => (await cdp("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true })).result?.value
  await cdp("Page.enable"); await cdp("Runtime.enable")
  await cdp("Fetch.enable", { patterns: [{ urlPattern: `${target}/*` }] })
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await cdp("Page.navigate", { url: target + "/hub#page=agents" })
  for (let i = 0; i < 100 && !(await ev(`!!document.querySelector('#wall-agents-page [data-agm-act=menu]')`)); i++) await sleep(200)
  await sleep(1500)
  const ids = await ev(`[...document.querySelectorAll('#wall-agents-page [data-agm-act=menu]')].map(b => b.dataset.id)`)
  check("agents page drawn with … buttons", ids && ids.length >= 2, { rows: ids })
  const [A, B] = ids
  const state = `(() => { const p = document.getElementById('wall-agents-page'); const btn = id => p.querySelector('[data-agm-act=menu][data-id="' + id + '"]'); return { open: [...p.querySelectorAll('[data-agm-act=menu][aria-expanded=true]')].map(b => b.dataset.id), menus: p.querySelectorAll('#agm-menu').length } })()`
  const click = (id) => ev(`document.querySelector('#wall-agents-page [data-agm-act=menu][data-id="${id}"]').click()`)
  const key = async (k) => { await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: 27 }); await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: 27 }) }
  // Arm the patch path: one non-menu repaint first, so the page was patched at least once.
  const markFolds = `(() => { document.querySelectorAll('#wall-agents-page [data-cap]').forEach(b => b.__ds = 1); return true })()`
  const foldsKept = `[...document.querySelectorAll('#wall-agents-page [data-cap]')].every(b => b.__ds === 1)`
  const markRows = `(() => { document.querySelectorAll('#wall-agents-page [data-cap] > *').forEach(r => { r.__ds = 1; r.__dsHtml = r.outerHTML }); return document.querySelectorAll('#wall-agents-page [data-cap] > *').length })()`
  // Rows that were swapped although their markup did not change (should be 0), and rows kept.
  const rowsKept = `(() => { const rows = [...document.querySelectorAll('#wall-agents-page [data-cap] > *')]; return { kept: rows.filter(r => r.__ds === 1).length, swappedSame: rows.filter(r => r.__ds !== 1 && window.__dsBefore && window.__dsBefore[r.dataset.key] === r.outerHTML).length } })()`
  const snap = `(() => { window.__dsBefore = {}; document.querySelectorAll('#wall-agents-page [data-cap] > *').forEach(r => window.__dsBefore[r.dataset.key] = r.outerHTML); return true })()`
  // A repaint with nothing changed in the shell: hashchange to the same page (render()).
  const repaint = async () => { await ev(`(() => { location.hash = location.hash.includes('ds=1') ? '#page=agents' : '#page=agents&ds=1'; return true })()`); await sleep(600) }
  await repaint(); await repaint(); await ev(markFolds); const n = await ev(markRows); await ev(snap); await repaint()
  const k1 = await ev(rowsKept)
  check("repaint with the shell unchanged patches rows: folds kept, no unchanged row swapped", (await ev(foldsKept)) && k1.swappedSame === 0 && k1.kept >= 1, { rows: n, ...k1 })

  await click(A); await sleep(400)
  check("open menu on row A", JSON.stringify(await ev(state)) === JSON.stringify({ open: [A], menus: 1 }), await ev(state))
  await ev(markFolds); await repaint()
  check("repaint with menu open: patch path, menu stays open", (await ev(foldsKept)) && JSON.stringify((await ev(state)).open) === JSON.stringify([A]), await ev(state))
  await cdp("Page.captureScreenshot", { format: "png" }).then((s) => writeFileSync(join(out, "1-menu-open-A.png"), Buffer.from(s.data, "base64")))
  await key("Escape"); await sleep(400)
  check("Escape closes it", JSON.stringify(await ev(state)) === JSON.stringify({ open: [], menus: 0 }), await ev(state))
  await cdp("Page.captureScreenshot", { format: "png" }).then((s) => writeFileSync(join(out, "2-after-escape.png"), Buffer.from(s.data, "base64")))
  await click(A); await sleep(300); await click(A); await sleep(400)
  check("… again closes it", JSON.stringify(await ev(state)) === JSON.stringify({ open: [], menus: 0 }), await ev(state))
  await click(A); await sleep(300); await ev(`document.querySelector('.agm-page').click()`); await sleep(400)
  check("click outside closes it", JSON.stringify(await ev(state)) === JSON.stringify({ open: [], menus: 0 }), await ev(state))
  await click(A); await sleep(300); await click(B); await sleep(400)
  check("row A then row B: only B open, one #agm-menu", JSON.stringify(await ev(state)) === JSON.stringify({ open: [B], menus: 1 }), await ev(state))
  await cdp("Page.captureScreenshot", { format: "png" }).then((s) => writeFileSync(join(out, "3-menu-A-then-B.png"), Buffer.from(s.data, "base64")))
  await key("Escape"); await sleep(400)
  // The "Active" tick: change one row's markup and repaint — only that row is replaced.
  await ev(markFolds); const n2 = await ev(markRows); await ev(snap)
  const first = await ev(`(() => { const r = document.querySelector('#wall-agents-page [data-cap] > *'); r._fdHtml = 'stale'; return r.dataset.key })()`)
  await repaint()
  const k2 = await ev(rowsKept), firstSwapped = await ev(`document.querySelector('#wall-agents-page [data-cap] > [data-key="${first}"]').__ds !== 1`)
  check("a changed row is redrawn alone: folds kept, it is swapped, no unchanged row swapped", (await ev(foldsKept)) && firstSwapped && k2.swappedSame <= 1, { rows: n2, first, ...k2 })
  check("no page errors", errors.length === 0, errors)
} finally {
  ws?.close(); await closeChrome(chrome, port); rmSync(profile, { recursive: true, force: true })
}
writeFileSync(join(out, "report.json"), JSON.stringify({ checkedAt: new Date().toISOString(), results }, null, 2))
process.exit(results.every((r) => r.ok) ? 0 : 1)
