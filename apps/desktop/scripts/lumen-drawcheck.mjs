// node scripts/lumen-drawcheck.mjs <out folder> [pictures|counts|living]   Drawings on a spoken line, in Lumen's own page in a headless browser: one picture per
// sample, taken when its last part is in. It starts its own server on a free port with an empty data folder, and stops it. Exit 1 on an error.
import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const out = path.resolve(process.argv[2] || "lumen-drawcheck"), only = process.argv[3]
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)) }) })

const plant = { kind: "flow", items: [{ t: "Seed", at: "seed" }, { t: "Water", at: "water" }, { t: "Flower", at: "flower", key: 1 }] }
const sum = { kind: "code", lang: "python", code: ["total = 0", "for p in prices:", "    total += p", "print(total)"] }
// As AgentX sends it: the facts it read, and the link and time under them.
const card = (facts, said) => ({ kind: "card", ref: facts.url, lang: "en", source: `${new URL(facts.url).host} · 09:00`, card: { what: "issue", project: "acme/shop", number: 12, title: "Show prices with tax in the basket", state: "open", owners: ["Robin"], done: 3, total: 5, moved: { at: 1767340800000 - 2 * 36e5, by: "Sam" }, read: 1767340800000, ...facts }, items: Object.entries(said).map(([row, at]) => ({ row, at })) })
const SAMPLES = {
  code: { text: "We start at zero, then we take each price and add it to the total.", draw: { ...sum, items: [{ line: 1, at: "zero", val: "total = 0" }, { line: 2, part: "p", at: "each", note: "one price at a time" }, { line: 3, part: "+= p", at: "add", note: "the total grows", val: "total = 2" }] } },
  codechange: { text: "This prints the total, but when we double each price it prints twice as much.", draw: { ...sum, example: true, items: [{ line: 4, at: "prints", out: "5" }, { line: 3, to: "    total += p * 2", part: "* 2", at: "double", note: "only this is new" }, { line: 4, at: "twice", out: "10", val: "total = 10" }] } },
  codearabic: { text: "نبدأ من الصفر ثم نضيف كل سعر إلى المجموع ثم نطبع الناتج.", draw: { ...sum, items: [{ line: 1, at: "الصفر", note: "البداية من الصفر" }, { line: 3, part: "total += p", at: "نضيف", note: "نضيف كل سعر" }, { line: 4, at: "نطبع", note: "نطبع المجموع", out: "5" }] } },
  codelong: { text: "First we ask for the orders, then we keep the paid ones, and at the end we count them.", draw: { kind: "code", lang: "js", code: ["// how many orders are paid", "async function paidOrders(shop, day) {", "  const url = `/shops/${shop}/orders`;", "  const reply = await fetch(url);", "  const orders = await reply.json();", "  const paid = orders.filter(o => o.paid);", "  if (!paid.length) return 0;", "  console.log('paid', paid.length, day);", "  return paid.length;", "}"], items: [{ line: 4, part: "fetch(url)", at: "ask", note: "ask the shop" }, { line: 6, part: "o => o.paid", at: "keep", note: "only the paid ones are kept" }, { line: 9, at: "count", val: "paid.length = 3", out: "paid 3 2026-05-01\nfinished" }] } },
  codebroken: { text: "This code names a line that is not there, so its words show as they always did.", draw: { ...sum, items: [{ line: 9, at: "line" }] }, words: true },
  math: { text: "Twice a number plus three is eleven, so we subtract three on both sides, and then we divide by two and get four.", draw: { kind: "math", items: [{ tex: "\\hl{2x} + 3 = 11", at: "twice" }, { tex: "2x = 11 \\hl{- 3}", at: "subtract", note: "on both sides" }, { tex: "2x = \\hl{8}", at: "sides" }, { tex: "x = \\hl{\\frac{8}{2}} = 4", at: "divide", note: "by two" }] } },
  mathglide: { text: "Under the root stands b squared, and here we take away four a c, all of it over two a.", draw: { kind: "math", items: [{ tex: "x = \\frac{-b \\pm \\sqrt{\\hl{b^2} - 4ac}}{2a}", at: "squared" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - \\hl{4ac}}}{2a}", at: "four" }, { tex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{\\hl{2a}}", at: "over", note: "twice the first one" }] } },
  matharabic: { text: "نجمع الأعداد من واحد إلى مئة ثم نضرب ثم نقسم على اثنين.", draw: { kind: "math", items: [{ tex: "\\hl{\\sum_{k=1}^{100} k} = \\frac{100 \\cdot 101}{2}", at: "نجمع", note: "مجموع الأعداد" }, { tex: "\\sum_{k=1}^{100} k = \\frac{\\hl{10100}}{2}", at: "نضرب", note: "نضرب أولا" }, { tex: "\\sum_{k=1}^{100} k = \\hl{5050}", at: "نقسم", note: "ثم نقسم" }] } },
  mathmatrix: { text: "Take the first row times the column, then the second and the last, and the result is this.", draw: { kind: "math", items: [{ tex: "\\begin{pmatrix} \\hl{1} & \\hl{2} \\\\ 3 & 4 \\\\ 5 & 6 \\\\ 7 & 8 \\end{pmatrix} \\begin{pmatrix} \\hl{1} \\\\ \\hl{2} \\end{pmatrix}", at: "first" }, { tex: "= \\left[\\begin{array}{c|c} 5 & 1 \\\\ 11 & 2 \\\\ 17 & 3 \\\\ 23 & 4 \\end{array}\\right]", at: "result" }] } },
  mathlong: { text: "One, two, three, four, five and six lines of it, each of them with a note.", draw: { kind: "math", example: true, items: ["one", "two", "three", "four", "five", "six"].map((at, i) => ({ at, tex: `(a+b)^${i + 2} = a^${i + 2} + \\hl{${i + 2}a^{${i + 1}}b} + \\cdots`, note: `line ${i + 1} of them all` })) } },
  mathbroken: { text: "This math cannot be set, so its words show as they always did.", draw: { kind: "math", items: [{ tex: "\\nonsense{2}", at: "math" }] }, words: true },
  cardgithub: { text: "This issue is about the prices. Robin has it, three of five points are done, and Sam wrote on it last.", draw: card({ forge: "github", url: "https://github.com/acme/shop/issues/12" }, { title: "issue", owner: "Robin", progress: "three", last: "Sam" }) },
  cardgitlab: { text: "This issue is about the prices. Robin has it, three of five points are done, and Sam wrote on it last.", draw: card({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/12" }, { title: "issue", owner: "Robin", progress: "three", last: "Sam" }) },
  cardarabic: { text: "هذه المهمة عن الأسعار وعند روبن وقد أنجز ثلاث نقاط من خمس.", draw: { ...card({ forge: "github", url: "https://github.com/acme/shop/issues/12", title: "عرض الأسعار مع الضريبة في السلة" }, { title: "المهمة", owner: "روبن", progress: "ثلاث" }), lang: "ar" } },
  cardclosed: { text: "That issue is closed, and its title is a long one.", draw: card({ forge: "gitlab", url: "https://git.example.com/acme/shop/-/issues/12", state: "closed", done: 0, total: 0, owners: [], moved: { at: 1767340800000 - 3 * 864e5 }, title: "Show the price with tax on every page of the shop, in the basket and on the bill for companies" }, { title: "issue" }) },
  cardbroken: { text: "This card was never filled in, so its words show as they always did.", draw: { kind: "card", ref: "https://github.com/acme/shop/issues/12", items: [{ row: "title", at: "card" }] }, words: true },
  flow: { text: "You plant the seed, you water it every day, and after some weeks comes the flower.", draw: plant },
  late: { text: "You plant the seed. Then you water it every day. After some weeks comes the flower.", draw: plant, late: 450 },
  bars: { text: "Say the small shop sells ten cakes a day, and the big shop sells forty.", draw: { kind: "bars", example: true, items: [{ t: "Small shop", v: 10, at: "ten" }, { t: "Big shop", v: 40, at: "forty", key: 1 }] } },
  curve: { text: "Your debt grows slowly at first, and then the same rate makes it climb fast.", draw: { kind: "curve", example: true, x: [0, 10], y: [0, 30], xl: "years", yl: "debt", items: [{ f: "exp(x/3)", at: "grows" }, { p: [8, 14.4], t: "climbs fast", at: "climb" }] } },
  graphstudy: { text: "The curve crosses zero three times, it has a top here and a bottom there, and in the middle it falls with this slope.", draw: { kind: "curve", example: true, x: [-3, 3], y: [-5, 5], xl: "x", yl: "y", items: [{ f: "x^3-3*x", t: "x³ − 3x", at: "curve" }, { mark: "root", at: "zero" }, { mark: "highest", t: "Top", at: "top" }, { mark: "lowest", t: "Bottom", at: "bottom" }, { tangent: 0, t: "Slope =", at: "slope" }] } },
  grapharea: { text: "The line and the bow meet twice, and between them lies this area.", draw: { kind: "curve", example: true, x: [0, 5], y: [0, 5], xl: "Metres", yl: "Height", items: [{ f: "4*x-x^2", t: "Bow", at: "bow" }, { f: "x", t: "Line", at: "line" }, { mark: "meet", at: "twice" }, { area: [0, 3], between: true, t: "Area =", at: "area" }] } },
  graphbranches: { text: "This curve has two branches, it never touches this wall, and far out it comes close to this line.", draw: { kind: "curve", example: true, x: [-4, 6], y: [-6, 8], xl: "x", yl: "y", items: [{ f: "1/(x-1)+2", t: "1/(x−1) + 2", at: "curve" }, { asymptote: "x = 1", t: "x = 1", at: "wall" }, { asymptote: "y = 2", t: "y = 2", at: "line" }] } },
  graphfour: { text: "One grows in a line, two as a square, three as a cube and four slows down.", draw: { kind: "curve", source: "Worked out", x: [0, 4], y: [0, 10], xl: "Weeks", yl: "Litres", items: [{ f: "x", t: "Line", at: "one" }, { f: "x^2", t: "Square", at: "two" }, { f: "x^3", t: "Cube", at: "three" }, { f: "3*log(x+1)", t: "Slows down", at: "four" }] } },
  grapharabic: { text: "يرتفع المنحنى إلى أعلى نقطة ثم ينزل ويقطع المحور هنا والمساحة تحته هكذا.", draw: { kind: "curve", example: true, x: [-1, 5], y: [-3, 5], xl: "الزمن بالثواني", yl: "الارتفاع", items: [{ f: "4*x-x^2", t: "المنحنى", at: "المنحنى" }, { mark: "highest", t: "أعلى نقطة =", at: "أعلى" }, { mark: "root", at: "المحور" }, { tangent: 3, t: "الميل =", at: "هنا" }, { area: [0, 4], t: "المساحة =", at: "والمساحة" }] } },
  graphbroken: { text: "This graph asks for a mark that does not exist, so its words show as they always did.", draw: { kind: "curve", example: true, x: [0, 4], y: [0, 4], items: [{ f: "x", at: "graph" }, { mark: "middle", at: "mark" }] }, words: true },
  varytable: { text: "The function goes up to minus one, then down until one, and then up again, and at each place it has this value.", draw: { kind: "vary", example: true, f: "x^3-3*x", x: [-3, 3], items: [{ row: "x", at: "places" }, { row: "slope", at: "goes" }, { row: "f", at: "value" }] } },
  varyrounded: { text: "The sine goes up, then down, then up again, and at each place it has this value.", draw: { kind: "vary", example: true, f: "sin(x)", x: [0, 6], items: [{ row: "x", at: "sine" }, { row: "slope", at: "down" }, { row: "f", at: "value" }] } },
  varyarabic: { text: "يرتفع ثم ينخفض ثم يرتفع، وهذه قيمته في كل نقطة.", draw: { kind: "vary", example: true, f: "x^2-4*x+3", x: [0, 5], items: [{ row: "x", at: "يرتفع" }, { row: "slope", at: "ينخفض" }, { row: "f", at: "قيمته" }] } },
  varybroken: { text: "This table is for a formula with a gap in it, so its words show as they always did.", draw: { kind: "vary", example: true, f: "1/x", x: [-1, 1], items: [{ row: "x", at: "table" }] }, words: true },
  versus: { text: "Renting keeps you free to move, but buying builds something of your own.", draw: { kind: "versus", items: [{ t: "Rent", at: "renting" }, { t: "Free to move", at: "free" }, { t: "Buy", at: "buying", side: 1 }, { t: "Your own", at: "own", side: 1 }] } },
  number: { text: "Light needs about eight minutes to come from the sun.", draw: { kind: "number", source: "NASA", items: [{ t: "minutes", v: 8, at: "eight" }] } },
  arabic: { text: "نزرع البذرة ثم نسقيها كل يوم ثم تظهر الزهرة.", draw: { kind: "flow", items: [{ t: "البذرة", at: "البذرة" }, { t: "الماء", at: "نسقيها" }, { t: "الزهرة", at: "الزهرة", key: 1 }] } },
  broken: { text: "This one has a drawing that is not valid, so its words show as they always did.", draw: { kind: "bars", items: [{ t: "a", v: "x", at: "one" }] }, words: true },
}

const port = await freePort(), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lumen-check-"))
fs.mkdirSync(out, { recursive: true })
// stands in for AgentX: takes what a drawing that is played with shows, and answers "why?" in a talk when `talk` is set
const told = []
let talk = false
const agentx = http.createServer(async (q, s) => { let b = ""; for await (const d of q) b += d; if (q.url !== "/voice/screen") { s.writeHead(404); return s.end() } told.push(JSON.parse(b)); s.end(JSON.stringify({ talk: talk && told.at(-1).why })) })
await new Promise((r) => agentx.listen(0, "127.0.0.1", r))
const server = spawn(process.execPath, [path.join(import.meta.dirname, "../resources/lumen/live.mjs"), String(port)], { env: { ...process.env, LUMEN_DATA: `${tmp}/data`, LUMEN_APP: "", AGENTX_DAEMON_URL: `http://127.0.0.1:${agentx.address().port}` }, stdio: "ignore" })
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-angle=metal", "--enable-gpu", "--window-size=720,405", `--user-data-dir=${tmp}/chrome`, "about:blank"])
const stop = (code) => { server.kill(); chrome.kill(); setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); process.exit(code) }, 500) }
setTimeout(() => { console.error("TIMEOUT"); stop(2) }, 150000)

const debug = await new Promise((ok) => { let s = ""; chrome.stderr.on("data", (d) => { s += d; const m = s.match(/127\.0\.0\.1:(\d+)/); if (m) ok(m[1]) }) })
let page
while (!page) { await sleep(100); page = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((p) => p.type === "page") }
const ws = new WebSocket(page.webSocketDebuggerUrl), waiting = new Map(), errors = []
await new Promise((r) => (ws.onopen = r))
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); waiting.get(d.id)?.(d) }
let n = 0
const cmd = (method, params = {}) => new Promise((ok) => { waiting.set(++n, ok); ws.send(JSON.stringify({ id: n, method, params })) })
const ev = async (expression) => { const { result } = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) errors.push(result.exceptionDetails.exception?.description); return result.result.value }
const line = (body) => fetch(`http://127.0.0.1:${port}/line`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line: 0, ...body }) })

await cmd("Runtime.enable")
await cmd("Page.enable")
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
for (let i = 0; i < 100 && !(await fetch(`http://127.0.0.1:${port}/state`).catch(() => null)); i++) await sleep(50)
await cmd("Page.navigate", { url: `http://127.0.0.1:${port}/` })
for (let i = 0; i < 80 && !(await ev("window.ST?.ready")); i++) await sleep(100)

const report = {}
if (!only || only === "pictures") {
for (const [name, s] of Object.entries(SAMPLES)) {
  const ms = s.text.length * 20 // about three times as fast as speech
  await line({ talk: name, state: "start", text: s.text, startsAt: Date.now(), ...(s.late ? {} : { draw: s.draw }) })
  if (s.late) { await sleep(s.late); await line({ talk: name, state: "draw", draw: s.draw }) }
  await sleep(ms - (s.late ?? 0) - 100)
  await line({ talk: name, state: "end", ms })
  await sleep(800)
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  const got = JSON.parse(await ev(`JSON.stringify({drawn: run.places.filter(p => p.draw).length, shown: run.places.filter(p => p.draw).flatMap(p => p.draw.items).filter(q => q.at <= clock).length, text: run.places.flatMap(p => p.lines.flat()).map(w => w.t).join(' '), errs: ST.errs.splice(0)})`))
  report[name] = got
  if (got.text !== s.text) errors.push(`${name}: the words changed`)
  if (s.words ? got.drawn || !got.errs.length : got.drawn !== 1 || got.shown !== s.draw.items.length || got.errs.length) errors.push(`${name}: ${JSON.stringify(got)}`)
}
// two lines with a pause between them: a part waits for its word in the next line, and so does a drawing sent late
for (const late of [false, true]) {
  const name = late ? "two-lines-late" : "two-lines", draw = { kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, seen = []
  const look = async () => seen.push(await ev("run.places.filter(p => p.draw).flatMap(p => p.draw.items).filter(q => q.at <= clock).length"))
  await line({ talk: name, state: "start", text: "Plant the seed.", startsAt: Date.now(), ...(late ? {} : { draw }) })
  if (late) { await sleep(300); await line({ talk: name, state: "draw", draw }) }
  await sleep(600)
  await line({ talk: name, state: "end", ms: late ? 900 : 600 })
  await sleep(700)
  await look()
  await line({ talk: name, line: 1, state: "start", text: "Then water it every day.", startsAt: Date.now() })
  await sleep(1400)
  await look()
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
  if (seen.join() !== (late ? "0,2" : "1,2")) errors.push(`${name}: parts shown ${seen}`)
}
// a line's end arrives while it is still heard: the wait for another line starts after its sound, and a cut ends it
await ev("window.waits = new Map(); const set = setTimeout, clear = clearTimeout; window.setTimeout = (f, ms) => { const id = set(f, ms); if (ms >= 6000) waits.set(id, ms); return id }; window.clearTimeout = (id) => { waits.delete(id); clear(id) }; 0")
const waits = async () => JSON.parse(await ev("JSON.stringify([...waits.values()])"))
await line({ talk: "timer", state: "start", text: "Plant the seed.", startsAt: Date.now() })
await line({ talk: "timer", state: "end", ms: 5000 })
await sleep(200)
const open = await waits()
await line({ talk: "timer", state: "cut" })
await sleep(200)
const left = await waits()
if (!open.some((ms) => ms > 10000) || left.some((ms) => ms > 10000)) errors.push(`timer: ${open} then ${left}`)
}
if (!only || only === "living") {
// the ball on a hill (#3980): a guess drawn by mouse, finger and keys, the real path beside it, the hill changed while it rolls, and "why?"
const LIVING = { kind: "live", model: "hill", example: true, set: { height: 1.2 }, ask: "Draw where the ball will land", items: [{ part: "hill", t: "Hill", at: "hill" }, { part: "ball", t: "Ball", at: "ball" }] }
const pressed = []
const button = http.get(`http://127.0.0.1:${port}/button`, (res) => res.on("data", (d) => { for (const l of String(d).split("\n")) if (l.startsWith("data:")) pressed.push(JSON.parse(l.slice(5))) })).on("error", () => {})
await ev("import('/living.mjs').then((m) => { window.L = m }).then(() => import('/hill.mjs')).then((m) => { window.H = m; return 0 })")
const shoot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
const begin = async (name) => { await line({ talk: name, state: "start", text: "Here is a hill with a ball on top.", startsAt: Date.now(), draw: LIVING }); await sleep(900); await line({ talk: name, state: "end", ms: 900 }); await sleep(1100) }
const hill = async () => JSON.parse(await ev("JSON.stringify((() => { const d = L.on(); if (!d) return null; const h = d.e.hill; return { ...h.now(), gap: h.gap, points: h.guess.length, before: h.before.length, came: d.e.came, says: document.querySelector('#play1 p').textContent, why: !document.getElementById('why').hidden, roll: !document.getElementById('roll').hidden, errs: ST.errs.slice() } })())"))
const spot = async (x, y) => JSON.parse(await ev(`JSON.stringify(L.between(L.on().h).out(...H.toBox(${x}, ${y})))`))
const middle = async (id) => JSON.parse(await ev(`JSON.stringify((() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width, r.height] })())`))
const mouse = (type, [x, y], more = {}) => cmd("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...more })
const click = async (id) => { const p = await middle(id); await mouse("mousePressed", p); await mouse("mouseReleased", p); await sleep(150) }
const arc = (to) => Array.from({ length: 12 }, (_, i) => [to * (i + 1) / 12, 1.6 * (1 - ((i + 1) / 12) ** 2)])
const stroke = async (to, n = 12) => { await mouse("mousePressed", await spot(0.02, 1.6)); for (const p of arc(to).slice(0, n)) { await mouse("mouseMoved", await spot(...p)); await sleep(12) } await mouse("mouseReleased", await spot(...arc(to)[n - 1])); await sleep(60) }
const key = async (k, code) => { for (const type of ["keyDown", "keyUp"]) await cmd("Input.dispatchKeyEvent", { type, key: k, code: k, windowsVirtualKeyCode: code }) }
const landed = async () => { for (let i = 0; i < 80; i++) { const h = await hill(); if (h?.phase === "done") return h; await sleep(100) } return hill() }
const want = (what, ok, got) => { report[`living: ${what}`] = ok ? "ok" : got; if (!ok) errors.push(`living, ${what}: ${JSON.stringify(got)}`) }
const talkOver = async (name) => { await line({ talk: name, state: "cut" }); await ev("looks('orb'); looks('window'); 0"); await sleep(200) }

await begin("hill-mouse")
let h = await hill()
want("waits for a guess", h?.phase === "guess" && h.came && !h.why && !h.roll, h)
await shoot("living-1-guess")
await sleep(2500)
want("stays while it waits", (await hill())?.phase === "guess", await hill())
await stroke(3, 5)
h = await hill()
want("a line that stops in the air is not a guess", h.phase === "guess" && h.says === "Draw on, down to the ground", h)
await stroke(2)
h = await hill()
want("the ball rolls once the guess is down", h.phase === "roll" && Math.abs(h.guess - 2) < 0.1, h)
await sleep(700)
const slow = await hill(), g = await middle("grip"), to = await ev("(() => { const d = L.on(), b = L.between(d.h), H0 = d.e.hill.height; d.e.hill.height = 2; const p = b.out(...H.grip(d.e.hill)); d.e.hill.height = H0; return p[1] })()")
await mouse("mousePressed", g)
for (let i = 1; i <= 6; i++) { await mouse("mouseMoved", [g[0], g[1] + (to - g[1]) * i / 6]); await sleep(12) }
const steep = await hill()
await shoot("living-2-steeper")
await mouse("mouseReleased", [g[0], to])
want("the hill is pulled up while the ball rolls", steep.phase === "roll" && steep.height > 1.8 && steep.slope > slow.slope, [slow, steep])
await click("why")
h = await hill()
await sleep(250)
want("why? stops the ball and asks", h.held && pressed.at(-1)?.why === true && /rolling down|falling/.test(pressed.at(-1).moment), [h, pressed.at(-1)])
want("the talk hears it too", told.some((t) => t.why && t.text === pressed.at(-1)?.moment), told.at(-1))
await shoot("living-3-why")
const still = await hill()
await sleep(400)
want("it stays where it was", (await hill()).x === still.x, still)
// the answer comes as a line of its own, long after, with no drawing: the hill stays
await sleep(6500)
await line({ talk: "hill-answer", state: "start", text: "It is on the steepest part, so it gains speed fastest here.", startsAt: Date.now() })
await sleep(700)
h = await hill()
want("it stays for the answer", h?.held && h.x === still.x, h)
await shoot("living-4-answer")
await line({ talk: "hill-answer", state: "end", ms: 1200 })
await click("roll")
h = await landed()
want("the gap is shown", h.phase === "done" && Math.abs(h.gap) > 0.05 && /m (further|less far) than you guessed/.test(h.says) && h.why && h.roll, h)
await shoot("living-5-gap")
talk = true; pressed.length = 0
await click("why")
await sleep(200)
want("an open talk answers, not the orb too", told.at(-1)?.why && /has landed/.test(told.at(-1).text) && !pressed.some((p) => p.why), [told.at(-1), pressed])
talk = false
await click("roll")
want("roll again keeps the guess", (await hill()).phase === "roll" && Math.abs((await hill()).guess - 2) < 0.1, await hill())
await landed()
await ev("looks('orb'); 0")
await sleep(300)
want("the agent hears that it is gone", told.at(-1)?.text === "", told.at(-1))
await talkOver("hill-mouse")

// a finger, in a small window
await cmd("Emulation.setDeviceMetricsOverride", { width: 390, height: 300, deviceScaleFactor: 2, mobile: false })
await cmd("Emulation.setTouchEmulationEnabled", { enabled: true })
await begin("hill-finger")
const touch = (type, p) => cmd("Input.dispatchTouchEvent", { type, touchPoints: p ? [{ x: p[0], y: p[1] }] : [] })
await shoot("living-6-small")
await touch("touchStart", await spot(0.02, 1.6))
for (const p of arc(2)) { await touch("touchMove", await spot(...p)); await sleep(12) }
await touch("touchEnd")
await sleep(100)
h = await hill()
want("a finger draws the guess", h?.phase === "roll" && Math.abs(h.guess - 2) < 0.15, h)
const size = await middle("grip"), box = await middle("play1")
want("the handle is large enough for a finger, and all is inside the window", size[2] >= 44 && size[3] >= 44 && box[0] - box[2] / 2 >= 0 && box[0] + box[2] / 2 <= 390 && box[1] - box[3] / 2 >= 0, [size, box])
await touch("touchStart", size)
for (let i = 1; i <= 5; i++) { await touch("touchMove", [size[0], size[1] + i * 5]); await sleep(12) }
await touch("touchEnd")
want("a finger pulls the hill down", (await hill()).height < 1.15, await hill())
await landed()
await shoot("living-7-small-gap")
await cmd("Emulation.setTouchEmulationEnabled", { enabled: false })
await cmd("Emulation.setDeviceMetricsOverride", { width: 720, height: 405, deviceScaleFactor: 2, mobile: false })
await talkOver("hill-finger")

// keys only, and no movement for a person who asked for none
await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
await begin("hill-keys")
await ev("document.querySelector('#play1 input').focus(); 0")
for (let i = 0; i < 4; i++) await key("ArrowRight", 39)
h = await hill()
want("the arrow keys set a guess", h.phase === "guess" && h.guess > 0, h)
await key("Enter", 13)
await sleep(100)
h = await hill()
want("with reduced motion the result is there at once", h.phase === "done" && h.gap != null, h)
want("the keys stay beside the drawing", await ev("document.getElementById('play1').contains(document.activeElement) && document.activeElement.offsetParent !== null || document.activeElement.parentElement?.id === 'play1'"), await ev("document.activeElement.outerHTML"))
await shoot("living-8-reduced")
await ev("document.querySelector('#grip input').focus(); 0")
for (let i = 0; i < 3; i++) await key("ArrowUp", 38)
h = await hill()
want("the arrow keys raise the hill", h.phase === "ready" && Math.abs(h.height - 1.5) < 0.05 && h.roll, h)
await shoot("living-9-ready")
await cmd("Emulation.setEmulatedMedia", { features: [] })
const errs = await ev("JSON.stringify(ST.errs.splice(0))")
if (errs !== "[]") errors.push(`living: ${errs}`)
button.destroy()
}
if (!only || only === "counts") {
// what happened to a drawing is kept: seen once, put away while it still has words to come, nothing when it is put away after them
const counted = async () => (await (await fetch(`http://127.0.0.1:${port}/drawn`)).json()).kinds.ring ?? { shown: 0, closed: 0 }
const putAway = async (talk, ms, wait) => {
  await line({ talk, state: "start", text: "Rain fills the river and the river makes a cloud.", startsAt: Date.now(), draw: { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "River", at: "river" }, { t: "Cloud", at: "cloud" }] } })
  await line({ talk, state: "end", ms })
  await sleep(wait)
  await ev("looks('orb'); looks('window'); 0")
  await sleep(150)
  return counted()
}
const before = await counted(), early = await putAway("away-early", 3000, 1500), late = await putAway("away-late", 800, 2200)
const kept = [early.shown - before.shown, early.closed - before.closed, late.shown - early.shown, late.closed - early.closed].join()
if (kept !== "1,1,1,0") errors.push(`kept: ${kept}`)
// two drawings of one talk, the second one's words said first: when the other one opens, it still counts
const log = () => fs.readFileSync(`${tmp}/data/drawn.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((o) => `${o.did} ${o.kind}`)
let from = log().length
/** What was counted since the last look. */
const counts = async (name, want) => { await sleep(150); const got = log().slice(from).sort().join(); from = log().length; if (got !== want) errors.push(`count, ${name}: ${got || "nothing"}, not ${want || "nothing"}`) }
await line({ talk: "swapped", state: "start", text: "Rain fills the river.", startsAt: Date.now(), draw: [{ kind: "steps", items: [{ t: "Plant", at: "plant" }, { t: "Water", at: "water" }] }, { kind: "ring", items: [{ t: "Rain", at: "rain" }, { t: "Fills", at: "fills" }, { t: "River", at: "river" }] }] })
await sleep(300)
await line({ talk: "swapped", state: "end", ms: 1500 })
await sleep(900)
await line({ talk: "swapped", line: 1, state: "start", text: "Plant the seed. Then water it every day.", startsAt: Date.now() + 700 })
await line({ talk: "swapped", line: 1, state: "end", ms: 1500 })
await sleep(2600)
await counts("a live talk", "shown ring,shown steps")

// a recorded answer: six silent seconds, steps in the first half, a cycle in the second, and the same with a photo at its end
const rate = 8000, wav = Buffer.alloc(44 + rate * 6, 128)
wav.write("RIFF", 0); wav.writeUInt32LE(36 + rate * 6, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(rate * 6, 40)
const set = await ev("run.places[0].set"), ID = "rplcount001", OTHER = "rplcount002", PHOTO = "rplcount003"
const place = (kind, names, at, to, more = {}) => ({ move: "plain", set, lines: [names.map((t, i) => ({ t, at: at + i * 0.5, to: i === names.length - 1 ? to : at + i * 0.5 + 0.4 }))], draw: { kind, items: names.map((t, i) => ({ t, at: at + i * 0.5, ...more })) } })
const first = () => place("steps", ["Plant", "Water", "Wait"], 0.2, 2.8), second = () => place("ring", ["Rain", "River", "Cloud"], 3, 5.6)
for (const dir of ["runs", "audio", "media"]) fs.mkdirSync(`${tmp}/data/${dir}`, { recursive: true })
fs.writeFileSync(`${tmp}/data/media/${PHOTO}-0.png`, Buffer.from((await cmd("Page.captureScreenshot")).result.data, "base64"))
const keep = (id, places) => { fs.writeFileSync(`${tmp}/data/runs/${id}.json`, JSON.stringify({ id, agent: "a", question: "q", places })); fs.writeFileSync(`${tmp}/data/audio/${id}.m4a`, wav) }
keep(ID, [first(), second()])
keep(OTHER, [place("tree", ["Trunk", "Branch", "Leaf"], 0.2, 5.6)])
keep(PHOTO, [first(), place("gallery", ["Garden"], 3, 5.6, { url: `/media/${PHOTO}-0.png`, ratio: 1.78 })])
// played one and a half times as fast, to its end
const play = (id) => ev(`load("${id}", false).then(() => { a.defaultPlaybackRate = a.playbackRate = 1.5; return start() }).then(() => 0)`)
const ended = async (and = "") => { for (let i = 0; i < 120 && !(await ev(`a.ended${and}`)); i++) await sleep(100) }
const at = (t) => ev(`$('seek').value = ${t}; $('seek').oninput({ target: { value: ${t} } }); $('seek').onchange({ target: { value: ${t} } }); 0`)
await play(ID)
await ended()
await counts("played to its end", "shown ring,shown steps")
await ev("$('play').click(); 0")
await sleep(300)
await ended()
await counts("Play again", "replayed ring,replayed steps")
for (const t of [5.9, 5.7, 5.5, 5.3, 5.1]) await at(t)
await counts("five key presses on the track", "")
await at(3.1)
await ev("$('play').click(); 0")
await ended()
await counts("played from there", "replayed ring")
await play(ID)
await sleep(700)
await ev("a.pause(); looks('orb'); looks('window'); 0")
await counts("closed while paused", "closed steps,shown steps")
await ev("change({ place: 0, item: 0, t: 'Sow' })")
await counts("a corrected word", "")
await ev("change({ place: 0, kind: 'flow' })")
await counts("another kind of drawing", "changed steps")
// the next answer opens before the question is answered
await ev(`{ const real = window.fetch; window.fetch = async (u, o) => { if (u !== '/ask') return real(u, o); await load("${OTHER}", false); return new Response('{"ok":true}') } } 0`)
await play(ID)
await ended()
await ev("tell({ again: true, place: 1 })")
await counts("another explanation of one part", "changed ring,shown flow,shown ring")
await play(ID)
await ended()
await ev("tell({ again: true })")
await counts("another explanation of it all", "changed flow,changed ring,shown flow,shown ring")
await play(PHOTO)
await ended(" && poster")
await ev("start().then(() => 0)")
await sleep(300)
await ended()
await counts("Play again with a photo", "replayed gallery,replayed steps,shown gallery,shown steps")
errors.push(...JSON.parse(await ev("JSON.stringify(ST.errs.splice(0))")))
}

console.log(JSON.stringify({ report, errors }, null, 1))
stop(errors.length ? 1 : 0)
